import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'a1-耗时统计.py'
spec = importlib.util.spec_from_file_location('a1stats', SCRIPT)
stats = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stats)


class StatsTests(unittest.TestCase):
    def test_window_trace_partial_log_and_tokens(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def row(time, kind, payload):
                return {'timestamp':f'2026-11-20T00:00:{time:02d}+00:00','type':kind,'payload':payload}
            rows = [row(0,'event_msg',{'type':'token_count','info':{'total_token_usage':{'input_tokens':100}}}),
                    row(2,'response_item',{'type':'function_call','name':'js','call_id':'a'}),
                    row(3,'response_item',{'type':'function_call_output','call_id':'a'}),
                    row(4,'event_msg',{'type':'token_count','info':{'total_token_usage':{'input_tokens':160}}}),
                    row(5,'response_item',{'type':'function_call','name':'js','call_id':'b'}),
                    row(9,'response_item',{'type':'function_call_output','call_id':'b'})]
            log = root/'log.jsonl'
            log.write_text('\n'.join(map(json.dumps,rows))+'\n{"partial":')
            begin = stats.instant('2026-11-20T00:00:01+00:00') * 1000
            trace = root/'trace.jsonl'
            trace.write_text('\n'.join(json.dumps(e) for e in [
                {'event':'phase_start','phase':'G2','at':begin+100},
                {'event':'ax_complete','at':begin+200},
                {'event':'ax_error','at':begin+300},
                {'event':'phase_end','phase':'G2','at':begin+1100}]))
            case = root/'case.json'
            case.write_text(json.dumps({'receivedAt':'2026-11-20T00:00:01+00:00',
                'publishedVerifiedAt':'2026-11-20T00:00:06+00:00','sessionLog':str(log),
                'executionTrace':str(trace)}))
            report = stats.case_report(case)
            self.assertEqual(report['tool_calls'],2)
            self.assertEqual(report['paired_completed_calls'],1)
            self.assertEqual(report['tool_seconds_sum'],1)
            self.assertEqual(report['trace']['ax_reads'],1)
            self.assertEqual(report['trace']['phases'][0]['seconds'],1)
            self.assertEqual(report['token_usage_delta']['input_tokens'],60)
            with self.assertRaises(ValueError):
                stats.case_report(case,start='2026-11-20T00:00:07+00:00')
            with self.assertRaises(ValueError):
                stats.instant('2026-11-20T00:00:01')

    def test_token_counter_reset_is_unknown(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            log=root/'log.jsonl'
            log.write_text('\n'.join(json.dumps({'timestamp':f'2026-11-20T00:00:0{i}+00:00',
                'type':'event_msg','payload':{'type':'token_count','info':{'total_token_usage':{'input_tokens':value}}}})
                for i,value in enumerate([100,150,10,200])))
            case=root/'case.json'
            case.write_text(json.dumps({'receivedAt':'2026-11-20T00:00:01+00:00',
                'publishedVerifiedAt':'2026-11-20T00:00:04+00:00','sessionLog':str(log)}))
            self.assertIsNone(stats.case_report(case)['token_usage_delta'])


class PairedTraceTests(unittest.TestCase):
    def make_case(self, root, complete=True):
        begin = stats.instant('2026-11-20T00:00:00+00:00')*1000
        events=[]
        for i in range(8):
            at=begin+i*1000
            events.extend([{'event':'phase_start','phase':f'G{i+1}','item':1,'at':at},
                           {'event':'ax_complete','at':at+100},
                           {'event':'step_end','at':at+200}])
            if complete or i<7:
                events.append({'event':'phase_end','phase':f'G{i+1}','item':1,'at':at+900,'duration_ms':900})
        (root/'trace.jsonl').write_text('\n'.join(map(json.dumps,events)))
        (root/'session.jsonl').write_text('')
        record={'index':1,'title':'test','shortCode':'abc12','detailUrl':'https://a1.art/zh/abc12',
                'publishParams':{},'publishedVerifiedAt':begin+9000,'screenshots':[],
                'rework':{'count':2,'reasons':['a','b']},
                'credits':{'before':10,'after':7,'delta':3,'source':'balance+consumption_verified'},'traceStatus':'complete'}
        (root/'任务与状态.json').write_text(json.dumps({'receivedAt':begin,'publishedVerifiedAt':begin+9000,
            'sessionLog':str(root/'session.jsonl'),'executionTrace':str(root/'trace.jsonl'),'items':[record]}))

    def test_eight_phases_directory_summary_and_ax_assignment(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);self.make_case(root)
            report=stats.case_report(root)
            self.assertEqual(len(report['trace']['phase_summary']),8)
            self.assertEqual(report['trace']['ax_reads'],8)
            self.assertTrue(all(p['seconds']==0.9 and p['steps']==1 and p['ax_reads']==1 for p in report['trace']['phase_summary']))
            self.assertEqual(report['summary'],{'wall_seconds':9.0,'rework_count':2,'credits_delta':3})
            self.assertEqual(report['missing_fields'],[])

    def test_open_phase_unknown_credit_and_missing_fields(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);self.make_case(root,complete=False)
            file=root/'任务与状态.json';case=json.loads(file.read_text())
            case['items'][0]['detailUrl']=None
            case['items'][0]['credits']={'before':None,'after':None,'delta':None,'source':'unavailable'}
            file.write_text(json.dumps(case))
            report=stats.case_report(root)
            self.assertIsNone(report['trace']['phase_summary'][-1]['seconds'])
            self.assertIsNone(report['summary']['credits_delta'])
            self.assertIn('detailUrl',report['missing_fields'][0]['fields'])

    def test_cli_directory_phase_table(self):
        import subprocess, sys
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);self.make_case(root)
            result=subprocess.run([sys.executable,str(SCRIPT),'--case',str(root)],capture_output=True,text=True,check=True)
            self.assertIn('阶段耗时表',result.stdout)
            self.assertIn('G8 | 0.9 | 1 | 1',result.stdout)
            self.assertIn('9.0 | 2 | 3',result.stdout)


if __name__ == '__main__':
    unittest.main()
