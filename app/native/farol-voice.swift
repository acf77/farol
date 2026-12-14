// On-device dictation for Farol's chat composer.
//
// Captures the microphone itself and transcribes on this Mac: SpeechAnalyzer on
// macOS 26+, else SFSpeechRecognizer with requiresOnDeviceRecognition. Audio
// never leaves the machine; when on-device recognition is unavailable it
// refuses instead of falling back to Apple's servers.
//
// Protocol: one JSON object per line on stdout:
//   {"type":"installing"}  the on-device model is being downloaded
//   {"type":"ready"}       listening
//   {"type":"level","value":0.42}  microphone loudness, 0 (silence) to 1, about ten times a second
//   {"type":"partial","text":"…"}  volatile text, replaces the previous partial
//   {"type":"final","text":"…"}    settled text, clears the partial
//   {"type":"end"}         stopped cleanly
//   {"type":"error","code":"denied|unsupported|no-model|failed"}
// A line "stop" on stdin, or stdin closing, ends the session.

import AVFoundation
import Foundation
import Speech

let stdout = FileHandle.standardOutput
let stopLock = NSLock()
nonisolated(unsafe) var stopRequested = false  // guarded by stopLock

func emit(_ fields: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
  stdout.write(data + Data([0x0A]))
}

func fail(_ code: String) -> Never {
  emit(["type": "error", "code": code])
  exit(1)
}

/// Returns when the parent writes "stop" or closes stdin.
func waitForStop() async {
  await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
    DispatchQueue.global().async {
      while let line = readLine(), line.trimmingCharacters(in: .whitespaces) != "stop" {}
      stopLock.withLock { stopRequested = true }
      done.resume()
    }
  }
}

/// Reports the buffer's loudness, mapping -55 dB…-10 dB RMS onto 0…1.
func emitLevel(_ buffer: AVAudioPCMBuffer) {
  guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
  var sum: Float = 0
  for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
  let db = 20 * log10(max(sqrt(sum / Float(buffer.frameLength)), 1e-7))
  let level = min(max((Double(db) + 55) / 45, 0), 1)
  emit(["type": "level", "value": (level * 100).rounded() / 100])
}

func microphoneAllowed() async -> Bool {
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized: return true
  case .notDetermined: return await AVCaptureDevice.requestAccess(for: .audio)
  default: return false
  }
}

#if compiler(>=6.2)
func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
  let format = converter.outputFormat
  let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 1
  guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
  var fed = false
  var error: NSError?
  converter.convert(to: output, error: &error) { _, status in
    if fed {
      status.pointee = .noDataNow
      return nil
    }
    fed = true
    status.pointee = .haveData
    return buffer
  }
  return error == nil ? output : nil
}

@available(macOS 26, *)
func transcribeWithAnalyzer() async throws {
  guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) else { fail("unsupported") }
  let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
  if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    emit(["type": "installing"])
    try await install.downloadAndInstall()
  }
  guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { fail("unsupported") }

  let engine = AVAudioEngine()
  let input = engine.inputNode
  let micFormat = input.outputFormat(forBus: 0)
  guard let converter = AVAudioConverter(from: micFormat, to: format) else { fail("failed") }
  let (audio, feed) = AsyncStream<AnalyzerInput>.makeStream()
  input.installTap(onBus: 0, bufferSize: 4096, format: micFormat) { buffer, _ in
    emitLevel(buffer)
    if let converted = convert(buffer, with: converter) { feed.yield(AnalyzerInput(buffer: converted)) }
  }

  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let results = Task {
    for try await result in transcriber.results {
      emit(["type": result.isFinal ? "final" : "partial", "text": String(result.text.characters)])
    }
  }
  try await analyzer.start(inputSequence: audio)
  engine.prepare()
  try engine.start()
  emit(["type": "ready"])

  await waitForStop()
  engine.stop()
  input.removeTap(onBus: 0)
  feed.finish()
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  try await results.value
}
#endif

func transcribeWithRecognizer() async throws {
  guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer() else { fail("unsupported") }
  guard recognizer.supportsOnDeviceRecognition else { fail("no-model") }
  let status = await withCheckedContinuation { done in SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) } }
  guard status == .authorized else { fail("denied") }
  guard recognizer.isAvailable else { fail("unsupported") }

  let request = SFSpeechAudioBufferRecognitionRequest()
  request.requiresOnDeviceRecognition = true
  request.shouldReportPartialResults = true
  let engine = AVAudioEngine()
  let input = engine.inputNode
  input.installTap(onBus: 0, bufferSize: 4096, format: input.outputFormat(forBus: 0)) { buffer, _ in
    emitLevel(buffer)
    request.append(buffer)
  }

  let (results, sink) = AsyncThrowingStream<SFSpeechRecognitionResult, Error>.makeStream()
  let task = recognizer.recognitionTask(with: request) { result, error in
    if let result {
      sink.yield(result)
      if result.isFinal { sink.finish() }
    } else if let error {
      sink.finish(throwing: error)
    }
  }
  let reader = Task {
    do {
      for try await result in results {
        emit(["type": result.isFinal ? "final" : "partial", "text": result.bestTranscription.formattedString])
      }
    } catch {
      // Ending with no speech reports an error; only an error before stop is a failure.
      if !stopLock.withLock({ stopRequested }) { throw error }
    }
  }
  engine.prepare()
  try engine.start()
  emit(["type": "ready"])

  await waitForStop()
  engine.stop()
  input.removeTap(onBus: 0)
  request.endAudio()
  try await reader.value
  task.finish()
}

guard await microphoneAllowed() else { fail("denied") }
do {
  #if compiler(>=6.2)
  if #available(macOS 26, *) {
    try await transcribeWithAnalyzer()
  } else {
    try await transcribeWithRecognizer()
  }
  #else
  try await transcribeWithRecognizer()
  #endif
  emit(["type": "end"])
  exit(0)
} catch {
  fail("failed")
}
