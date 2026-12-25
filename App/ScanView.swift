import RoomPlan
import SwiftUI
import UIKit

struct ScanResult {
    var input: ScanInput
    var usdz: URL?
}

extension ScanInput {
    init(room: CapturedRoom, name: String) {
        func surface(_ s: CapturedRoom.Surface, kind: String?) -> ScanSurface {
            let m = s.transform
            return ScanSurface(
                id: s.identifier.uuidString,
                kind: kind,
                parent: s.parentIdentifier?.uuidString,
                c: [Double(m.columns.3.x), Double(m.columns.3.y), Double(m.columns.3.z)],
                a: [Double(m.columns.0.x), Double(m.columns.0.z)],
                w: Double(s.dimensions.x),
                h: Double(s.dimensions.y),
                curved: s.curve != nil
            )
        }
        self.init(
            name: name,
            walls: room.walls.map { surface($0, kind: nil) },
            items: room.doors.map { surface($0, kind: "door") }
                + room.windows.map { surface($0, kind: "window") }
                + room.openings.map { surface($0, kind: "opening") },
            sections: room.sections.map {
                ScanSection(label: String(describing: $0.label), c: [Double($0.center.x), Double($0.center.z)])
            }
        )
    }
}

/// Экран съёмки: стандартный вид RoomPlan с подсказками.
final class ScanController: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
    var onResult: ((CapturedRoom) -> Void)?
    var onError: ((String) -> Void)?
    private var roomView: RoomCaptureView?
    private var running = false

    override func viewDidLoad() {
        super.viewDidLoad()
        let view = RoomCaptureView(frame: self.view.bounds)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.captureSession.delegate = self
        view.delegate = self
        self.view.insertSubview(view, at: 0)
        roomView = view
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !running else { return }
        running = true
        UIApplication.shared.isIdleTimerDisabled = true
        roomView?.captureSession.run(configuration: RoomCaptureSession.Configuration())
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stop()
    }

    func stop() {
        guard running else { return }
        running = false
        UIApplication.shared.isIdleTimerDisabled = false
        roomView?.captureSession.stop()
    }

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        if let error {
            let text = error.localizedDescription
            DispatchQueue.main.async { self.onError?(text) }
            return false
        }
        return true
    }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        let text = error?.localizedDescription
        DispatchQueue.main.async {
            if let text { self.onError?(text) } else { self.onResult?(processedResult) }
        }
    }
}

private struct ScanContainer: UIViewControllerRepresentable {
    var finishing: Bool
    var onResult: (CapturedRoom) -> Void
    var onError: (String) -> Void

    func makeUIViewController(context: Context) -> ScanController {
        let controller = ScanController()
        controller.onResult = onResult
        controller.onError = onError
        return controller
    }

    func updateUIViewController(_ controller: ScanController, context: Context) {
        if finishing { controller.stop() }
    }
}

struct ScanScreen: View {
    var name: String
    var onDone: (ScanResult) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var finishing = false
    @State private var hint = true
    @State private var room: CapturedRoom? = nil
    @State private var error: String? = nil

    var body: some View {
        ZStack(alignment: .bottom) {
            ScanContainer(finishing: finishing, onResult: { room = $0 }, onError: { error = $0 })
                .ignoresSafeArea()
            HStack {
                Button("Отмена") { dismiss() }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(white: 0.25))
                    .foregroundStyle(.white)
                Spacer()
                TorchButton()
                Spacer()
                if let room {
                    Button("Построить план") { save(room) }
                        .buttonStyle(.borderedProminent)
                } else if finishing {
                    ProgressView().tint(.white)
                } else {
                    Button("Готово") { finishing = true }
                        .buttonStyle(.borderedProminent)
                }
            }
            .controlSize(.large)
            .padding()
        }
        .overlay(alignment: .top) {
            if hint {
                Text("Включите весь свет и закройте двери. Ведите телефон медленно: углы, пол, потолок.")
                    .font(.callout)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .padding(12)
                    .background(Color.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 12))
                    .padding(.horizontal)
                    .padding(.top, 64)
                    .allowsHitTesting(false)
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(6))
            withAnimation { hint = false }
        }
        .background(Color.black)
        .alert("Сканирование прервано", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("Закрыть") { dismiss() }
        } message: {
            Text(error ?? "")
        }
    }

    private func save(_ room: CapturedRoom) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".usdz")
        var saved: URL?
        do {
            try room.export(to: url, exportOptions: .parametric)
            saved = url
        } catch {
            saved = nil         // план важнее 3D-модели
        }
        onDone(ScanResult(input: ScanInput(room: room, name: name), usdz: saved))
        dismiss()
    }
}
