import Foundation

typealias Message = [String: String]

enum Failure: String {
    case speech, translation, `protocol`, overload, `internal`
}

// Chrome Native Messaging uses a native-endian UInt32 byte count before each JSON frame.
// The reader stays independent of model work so a port disconnect always cancels promptly.
enum Messaging {
    private static let outputLock = NSLock()

    static func read() -> AsyncStream<Message> {
        let (stream, queue) = AsyncStream.makeStream(of: Message.self, bufferingPolicy: .bufferingOldest(24))
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                var size: UInt32 = 0
                let count = fread(&size, 1, 4, stdin)
                if count == 0 { _exit(0) }
                guard count == 4, (1...32_768).contains(size) else { fail(.protocol) }
                var bytes = Data(count: Int(size))
                let received = bytes.withUnsafeMutableBytes { fread($0.baseAddress, 1, $0.count, stdin) }
                guard received == size, let message = try? JSONDecoder().decode(Message.self, from: bytes)
                else { fail(.protocol) }
                guard case .enqueued = queue.yield(message) else { fail(.overload) }
            }
        }
        return stream
    }

    static func send(_ message: Message) {
        outputLock.lock()
        defer { outputLock.unlock() }
        guard let bytes = try? JSONEncoder().encode(message), bytes.count <= 1_048_576 else { _exit(1) }
        var size = UInt32(bytes.count)
        var frame = Data(bytes: &size, count: 4)
        frame.append(bytes)
        do {
            try FileHandle.standardOutput.write(contentsOf: frame)
        } catch {
            _exit(1)
        }
    }

    // Never return framework diagnostics, which could contain private input.
    static func fail(_ failure: Failure) -> Never {
        send(["type": "error", "code": failure.rawValue])
        _exit(1)
    }
}
