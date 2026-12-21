// 当前 A1 输入组件适配器。仅由 cua_repl 中的页面 Locator 操作界面。
// 按组件显示的角色名称绑定文件；组件排列变化不改变角色与文件的对应关系。
import {waitForState} from './a1-ui.js';
const groupSelector = '.group_item-k9Zs';
const labelSelector = '.label-lczq';
const normalize = value => String(value ?? '').replace(/\uFEFF/g, '').replace(/\s+/g, '').toLowerCase();
export const a1InputRolePattern = /^(?:(?:man|woman|baby|boy|girl|person)[23]?|group|grandpa|grandma|dad|mom)$/;
const knownRole = a1InputRolePattern;
const normalizeRole = value => normalize(value)==='family' ? 'group' : normalize(value);

function bindingError(message, details) {
  const error = new Error(message);
  error.code = 'input_binding_invalid';
  error.details = details;
  error.actionNotInvoked = true;
  return error;
}

export function createA1Inputs({q, click, getMovePointer, trace = async () => {}, getUploadRecord = () => null}) {
  const groups = () => q.locator(groupSelector).filter({has:q.locator('input[type=file]'), visible:true});
  async function read() {
    const rows = await groups().evaluateAll(nodes => nodes.map(node => {
      const labels = node.querySelectorAll('.label-lczq');
      return {label:labels.length === 1 ? labels[0].textContent.trim() : null,
        labelCount:labels.length, hasImage:!!node.querySelector('img')};
    }));
    if (!rows.length || rows.some(row => row.label === null || !row.label)) {
      throw bindingError('当前输入组件缺少唯一角色标签，请局部重绑输入组件', rows);
    }
    return rows.map(row => ({...row, name:normalizeRole(row.label)}));
  }
  function assertRoles(rows, names) {
    const actual = rows.map(row => row.name);
    if (actual.length !== names.length || new Set(actual).size !== actual.length ||
        names.some(name => !actual.includes(name))) {
      throw bindingError('当前输入角色与任务不符，禁止按组件顺序分配模特', {actual, expected:names});
    }
  }
  async function group(name) {
    const rows = await read();
    const matches = rows.map((row, index) => row.name === name ? index : -1).filter(index => index >= 0);
    if (matches.length !== 1) throw bindingError(`未找到唯一的 ${name} 输入组件`, rows);
    // 每次重读名称后只使用当前位置，不缓存索引，也不采用任务输入顺序。
    const target = groups().nth(matches[0]);
    const label = await target.locator(labelSelector).innerText();
    if (normalizeRole(label) !== name) throw bindingError('输入组件在绑定期间重排，请局部重绑', {name, label});
    return target;
  }
  async function chooseRole(index, previous, name, hasNextRole) {
    const movePointer = hasNextRole ? await getMovePointer?.() : null;
    const target = groups().nth(index);
    if (normalizeRole(await target.locator(labelSelector).innerText()) !== previous.name) {
      throw bindingError('角色选择前组件发生变化，请局部重绑', {name});
    }
    await click(() => target.locator('.trigger-FAT9 .suffix-pqmK'));
    // 菜单候选可能与其他输入组件同名；只接受组件之外的可见菜单文字。
    const roleText = name==='group' ? '(?:Family|Group)' : name.replace(/([23])$/, '\\s*$1');
    const pattern = new RegExp('^\\s*' + roleText + '\\s*$', 'i');
    const options = q.getByText(pattern).filter({visible:true});
    let candidates;
    try {
      ({candidates} = await waitForState('input', {timeoutMs:2000, trace, probe:async()=>{
        const found = await options.evaluateAll(nodes => nodes.flatMap((node,index) =>
          node.closest('.group_item-k9Zs') ? [] : [{index,label:node.textContent?.trim().toLowerCase()}]));
        const current = name==='group' ? found.filter(({label})=>label==='family') : [];
        const candidates = (current.length ? current : found).map(({index})=>index);
        return {ok:candidates.length>0, candidates};
      }}));
    } catch (cause) {
      const error = bindingError(`角色 ${name} 的菜单候选未出现`, {cause:cause.message});
      error.actionNotInvoked = false;
      throw error;
    }
    if (candidates.length !== 1) {
      const error = bindingError(`角色 ${name} 的菜单候选不唯一`, {count:candidates.length});
      // 菜单已经打开；不自动重放打开动作。
      error.actionNotInvoked = false;
      throw error;
    }
    const option = () => options.nth(candidates[0]);
    const exitPoint = movePointer ? await option().evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return [8, Math.round(bounds.top + bounds.height / 2)];
    }) : null;
    await click(option);
    // 菜单关闭后，先沿原高度移出历史面板所在区域。
    if (exitPoint) await movePointer(exitPoint);
    let current;
    try {
      await waitForState('input', {timeoutMs:2000, trace, probe:async()=>{
        current = await read();
        return {ok:current.filter(row => row.name === name).length === 1};
      }});
    } catch {
      const error = bindingError(`角色 ${name} 选择后未保存`, current);
      error.actionNotInvoked = false;
      throw error;
    }
    await trace({event:'input_role_selected', name, previous:previous.label});
  }
  async function configure(names) {
    let rows = await read();
    if (rows.length !== names.length) throw bindingError('当前上传组件数量与任务不符', {actual:rows.length, expected:names.length});
    const actualRoles = rows.filter(row => knownRole.test(row.name)).map(row => row.name);
    if (new Set(actualRoles).size !== actualRoles.length) throw bindingError('当前输入角色重名，禁止猜测文件归属', rows);
    for (const name of names) {
      rows = await read();
      if (rows.some(row => row.name === name)) continue;
      const index = rows.findIndex(row => !names.includes(row.name) && !row.hasImage && !getUploadRecord(row.name));
      if (index < 0) throw bindingError(`没有可配置为 ${name} 的空输入组件`, rows);
      const hasNextRole = names.some(role => role !== name && !rows.some(row => row.name === role));
      await chooseRole(index, rows[index], name, hasNextRole);
    }
    rows = await read();
    assertRoles(rows, names);
    await trace({event:'input_bindings_verified', names:rows.map(row => row.name)});
    return rows.map(row => row.name);
  }
  return {
    read, configure,
    async names(expected) {
      const rows = await read();
      if (expected) assertRoles(rows, expected);
      return rows.map(row => row.name);
    },
    async thumbnail(name) { return (await group(name)).locator('img'); },
    async upload(name) {
      const target = await group(name);
      const change = target.locator('.picture_change-HMBu').filter({visible:true});
      if (await change.count() === 1) return change;
      return target.locator('.uploader_select-IIUL').filter({visible:true});
    },
  };
}
