import AppKit
import AVFoundation

struct Request: Decodable {
    let durationSeconds: Double
    let points: [Point]
}

struct Point: Decodable {
    let target: Double
    let reference: Double?
    let tail: Bool?
    let label: String
}

struct Sample: Encodable {
    let targetSeconds: Double
    let referenceRequestedSeconds: Double
    let resultRequestedSeconds: Double
    var mapping: String
    var labels: [String]
    var referenceActualSeconds: Double?
    var resultActualSeconds: Double?
}

struct Report: Encodable {
    let referenceDurationSeconds: Double
    let resultDurationSeconds: Double
    let resultWidth: Int
    let resultHeight: Int
    let samples: [Sample]
}

enum ComparisonError: LocalizedError {
    case invalidVideo(String)
    case invalidTime(String)
    case frame(String, Double, Error)
    case rendering

    var errorDescription: String? {
        switch self {
        case .invalidVideo(let path): return "无法读取视频轨道或时长：\(path)"
        case .invalidTime(let label): return "原片时间超出视频范围：\(label)"
        case .frame(let path, let seconds, let error):
            return "\(path) 在 \(seconds) 秒抽帧失败：\(error)"
        case .rendering: return "无法生成视频对照图"
        }
    }
}

struct Video {
    let path: String
    let generator: AVAssetImageGenerator
    let duration: Double
    let width: Int
    let height: Int
    let first: Double
    let last: Double

    init(path: String) async throws {
        self.path = path
        let asset = AVURLAsset(url: URL(fileURLWithPath: path))
        guard let track = try await asset.loadTracks(withMediaType: .video).first else {
            throw ComparisonError.invalidVideo(path)
        }
        let range = try await track.load(.timeRange)
        let size = try await track.load(.naturalSize)
        let transform = try await track.load(.preferredTransform)
        let display = CGRect(origin: .zero, size: size).applying(transform).standardized
        let frameRate = Double(try await track.load(.nominalFrameRate))
        duration = try await asset.load(.duration).seconds
        first = max(0, range.start.seconds)
        let end = min(duration, range.end.seconds)
        let frameInterval = frameRate.isFinite && frameRate > 0 ? 1 / frameRate : 1 / 30
        guard duration.isFinite, end.isFinite, first.isFinite, end > first,
              display.width.isFinite, display.height.isFinite, display.width >= 1, display.height >= 1 else {
            throw ComparisonError.invalidVideo(path)
        }
        width = Int(display.width.rounded())
        height = Int(display.height.rounded())
        last = max(first, end - frameInterval / 2)
        generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 320, height: 320)
        generator.requestedTimeToleranceBefore = CMTime(seconds: frameInterval, preferredTimescale: 60000)
        generator.requestedTimeToleranceAfter = CMTime(seconds: frameInterval, preferredTimescale: 60000)
    }

    func frame(at seconds: Double) async throws -> (CGImage, Double) {
        let requested = min(max(first, seconds), last)
        do {
            let (image, time) = try await generator.image(at: CMTime(seconds: requested, preferredTimescale: 60000))
            return (image, time.seconds)
        } catch {
            throw ComparisonError.frame(path, requested, error)
        }
    }
}

func render(referencePath: String, resultPath: String, output: String, request: Request) async throws -> Report {
    let reference = try await Video(path: referencePath)
    let result = try await Video(path: resultPath)
    var samples: [Sample] = []
    for point in request.points {
        let tail = point.tail == true
        let proportion = point.target / request.durationSeconds
        let source = tail ? reference.last : point.reference ?? (proportion * reference.duration)
        let target = tail ? result.last : point.target
        guard source <= reference.duration else { throw ComparisonError.invalidTime(point.label) }
        let referenceSeconds = min(max(reference.first, source), reference.last)
        let resultSeconds = min(max(result.first, target), result.last)
        let mapping = tail ? "实际尾帧" : point.reference == nil ? "按时长比例" : "指定时间"
        if let last = samples.last, abs(last.targetSeconds - point.target) < 0.0001,
           abs(last.referenceRequestedSeconds - referenceSeconds) < 0.0001,
           abs(last.resultRequestedSeconds - resultSeconds) < 0.0001 {
            let index = samples.count - 1
            samples[index].labels.append(point.label)
            if point.reference != nil || tail { samples[index].mapping = mapping }
        } else {
            samples.append(Sample(targetSeconds: point.target, referenceRequestedSeconds: referenceSeconds,
                                  resultRequestedSeconds: resultSeconds, mapping: mapping, labels: [point.label]))
        }
    }

    let width = 904
    let rowHeight = 350
    let height = ((samples.count + 1) / 2) * rowHeight
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
        throw ComparisonError.rendering
    }
    context.setFillColor(CGColor(gray: 0.11, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    for index in samples.indices {
        let (original, originalTime) = try await reference.frame(at: samples[index].referenceRequestedSeconds)
        let (generated, generatedTime) = try await result.frame(at: samples[index].resultRequestedSeconds)
        samples[index].referenceActualSeconds = originalTime
        samples[index].resultActualSeconds = generatedTime
        let left = CGFloat(index % 2 * 452 + 10)
        let bottom = CGFloat(height - (index / 2 + 1) * rowHeight)
        draw(original, in: CGRect(x: left, y: bottom + 12, width: 212, height: 286), using: context)
        draw(generated, in: CGRect(x: left + 220, y: bottom + 12, width: 212, height: 286), using: context)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        let labels = samples[index].labels.joined(separator: " / ")
        caption(String(format: "目标 %.2f 秒  %@", samples[index].targetSeconds, labels),
                at: CGRect(x: left, y: bottom + 323, width: 432, height: 20))
        caption(String(format: "原片 %.2f 秒", originalTime),
                at: CGRect(x: left, y: bottom + 301, width: 212, height: 20))
        caption(String(format: "成片 %.2f 秒", generatedTime),
                at: CGRect(x: left + 220, y: bottom + 301, width: 212, height: 20))
        NSGraphicsContext.restoreGraphicsState()
    }
    guard let image = context.makeImage(),
          let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.88]) else {
        throw ComparisonError.rendering
    }
    try jpeg.write(to: URL(fileURLWithPath: output), options: .atomic)
    return Report(referenceDurationSeconds: reference.duration, resultDurationSeconds: result.duration,
                  resultWidth: result.width, resultHeight: result.height, samples: samples)
}

func draw(_ image: CGImage, in bounds: CGRect, using context: CGContext) {
    let scale = min(bounds.width / CGFloat(image.width), bounds.height / CGFloat(image.height))
    let width = CGFloat(image.width) * scale
    let height = CGFloat(image.height) * scale
    context.draw(image, in: CGRect(x: bounds.midX - width / 2, y: bounds.midY - height / 2, width: width, height: height))
}

func caption(_ text: String, at bounds: CGRect) {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = .byTruncatingTail
    (text as NSString).draw(in: bounds, withAttributes: [
        .font: NSFont.systemFont(ofSize: 14, weight: .medium),
        .foregroundColor: NSColor.white,
        .paragraphStyle: style,
    ])
}

do {
    let args = CommandLine.arguments
    guard args.count == 5 else { throw ComparisonError.rendering }
    let request = try JSONDecoder().decode(Request.self, from: Data(args[4].utf8))
    let report = try await render(referencePath: args[1], resultPath: args[2], output: args[3], request: request)
    FileHandle.standardOutput.write(try JSONEncoder().encode(report))
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
