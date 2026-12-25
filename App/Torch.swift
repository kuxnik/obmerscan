import AVFoundation
import SwiftUI

/// Фонарик во время съёмки. ARKit держит камеру, но подсветкой управлять даёт.
enum Torch {
    static func set(_ on: Bool) -> Bool {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch, device.isTorchAvailable else { return false }
        do {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            device.torchMode = on ? .on : .off
            return true
        } catch {
            return false
        }
    }
}

struct TorchButton: View {
    @State private var on = false
    @State private var failed = false

    var body: some View {
        Button {
            if Torch.set(!on) { on.toggle(); failed = false } else { failed = true }
        } label: {
            Image(systemName: failed ? "flashlight.slash" : on ? "flashlight.on.fill" : "flashlight.off.fill")
                .frame(width: 28, height: 28)
        }
        .buttonStyle(.borderedProminent)
        .tint(on ? .yellow : Color(white: 0.25))
        .foregroundStyle(on ? .black : .white)
        .accessibilityLabel(on ? "Выключить фонарик" : "Включить фонарик")
        .onDisappear { _ = Torch.set(false) }
    }
}
