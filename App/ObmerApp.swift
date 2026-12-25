import AVFoundation
import RoomPlan
import SwiftUI

@main
struct ObmerApp: App {
    @StateObject private var store = Store()
    var body: some Scene {
        WindowGroup { RoomList().environmentObject(store) }
    }
}

struct RoomList: View {
    @EnvironmentObject private var store: Store
    @State private var path: [RoomFile] = []
    @State private var scanning = false
    @State private var error: String? = nil
    @State private var pending: ScanResult? = nil
    @State private var info: String? = nil

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(store.rooms) { room in
                    NavigationLink(value: room) {
                        VStack(alignment: .leading) {
                            Text(room.name)
                            Text(room.date.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .swipeActions(edge: .leading) {
                        Button("Из скана заново") { rebuild(room.id) }.tint(.blue)
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Удалить", role: .destructive) { store.delete(room.id) }
                    }
                }
            }
            .overlay {
                if store.rooms.isEmpty {
                    ContentUnavailableView("Комнат пока нет", systemImage: "square.dashed",
                                           description: Text("Нажмите «Сканировать» и обойдите комнату вдоль стен."))
                }
            }
            .navigationTitle("Обмер")
            .navigationDestination(for: RoomFile.self) { RoomScreen(file: $0) }
            .toolbar {
                Button("Пример") { add { ([try Core.shared.demo()], nil, nil) } }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: start) {
                    Label("Сканировать", systemImage: "viewfinder").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .padding()
            }
            .onAppear { store.reload() }
        }
        .fullScreenCover(isPresented: $scanning, onDismiss: build) {
            ScanScreen(name: "Комната \(store.rooms.count + 1)") { pending = $0 }
        }
        .alert("Готово", isPresented: Binding(get: { info != nil }, set: { if !$0 { info = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(info ?? "") }
        .alert("Не получилось", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    /// Новые планы из уже сделанного скана; старый план остаётся.
    private func rebuild(_ id: String) {
        guard let scan = store.scan(id) else {
            error = "У этой комнаты нет исходного скана."
            return
        }
        add { (try Core.shared.models(from: scan), scan, store.usdz(id)) }
    }

    private func start() {
        guard RoomCaptureSession.isSupported else {
            error = "Для сканирования нужен iPhone или iPad с лидаром."
            return
        }
        AVCaptureDevice.requestAccess(for: .video) { ok in
            DispatchQueue.main.async {
                if ok { scanning = true } else { error = "Нет доступа к камере. Включите его: Настройки → Обмер → Камера." }
            }
        }
    }

    /// После закрытия экрана съёмки, иначе сообщение об ошибке не покажется.
    private func build() {
        guard let result = pending else { return }
        pending = nil
        add {
            do {
                return (try Core.shared.models(from: result.input), result.input, result.usdz)
            } catch {
                store.keepFailed(result.input)
                throw error
            }
        }
    }

    private func add(_ make: () throws -> ([RoomModel], ScanInput?, URL?)) {
        do {
            let (models, scan, usdz) = try make()
            let made = try store.create(models, scan: scan, usdz: usdz)
            if made.count == 1 {
                path.append(made[0])
            } else {
                info = "В скане \(made.count) комнаты: " + made.map(\.name).joined(separator: ", ") + ". Каждая сохранена отдельным планом."
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
