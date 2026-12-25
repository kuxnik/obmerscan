import AVFoundation
import QuickLook
import RoomPlan
import SwiftUI

private enum Tab: String, CaseIterable, Identifiable {
    case inside = "Внутри", outside = "Снаружи", roof = "Крыша"
    var id: String { rawValue }
}

struct FloorID: Identifiable {
    var id: Int
}

struct ObjectScreen: View {
    var object: ObjectInfo
    var open: (RoomFile) -> Void
    @EnvironmentObject private var store: Store
    @State private var tab = Tab.inside
    @State private var floor = 1
    @State private var scanning = false
    @State private var walking = false
    @State private var scanned: ScanResult? = nil
    @State private var walked: OutsideInput? = nil
    @State private var share: ShareFile? = nil
    @State private var error: String? = nil
    @State private var pdf: URL? = nil
    @State private var choosing = false
    @State private var renaming = false
    @State private var deleting = false
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: PdfPick? = nil
    @State private var building: FloorID? = nil
    @State private var model3D: BuildingFile? = nil
    @State private var info: String? = nil

    private var title: String { store.objects.first { $0.id == object.id }?.name ?? object.name }
    private var files: [RoomFile] { store.rooms.filter { $0.object == object.id } }

    var body: some View {
        VStack(spacing: 0) {
            Picker("Раздел", selection: $tab) {
                ForEach(Tab.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            .padding(.vertical, 8)
            switch tab {
            case .inside: inside
            case .outside: outside
            case .roof: RoofTab(object: object)
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Переименовать", systemImage: "pencil") { name = title; renaming = true }
                    Button("Удалить проект", systemImage: "trash", role: .destructive) { deleting = true }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("Проект")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("3D", systemImage: "rotate.3d") { attempt { model3D = try store.building(object) } }
                    .disabled(files.isEmpty)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("PDF с рамками…", systemImage: "doc.richtext") { choosing = true }
                    Button("IFC для ArchiCAD", systemImage: "cube.transparent") {
                        attempt { share = ShareFile(url: try store.exportIFC(object)) }
                    }
                    .disabled(!files.contains { !$0.outside })
                } label: {
                    Image(systemName: "square.and.arrow.up")
                }
                .accessibilityLabel("Экспорт")
                .disabled(files.isEmpty && store.roof(object.id) == nil)
            }
        }
        .quickLookPreview($pdf)
        .alert("Имя проекта", isPresented: $renaming) {
            TextField("Название", text: $name)
            Button("Сохранить") { if !name.isEmpty { attempt { try store.renameObject(object.id, to: name) } } }
            Button("Отмена", role: .cancel) {}
        }
        .alert("Удалить проект?", isPresented: $deleting) {
            Button("Удалить", role: .destructive) { store.deleteObject(object.id); dismiss() }
            Button("Отмена", role: .cancel) {}
        } message: {
            Text("«\(title)» удалится со всеми сканами, планами и крышей. Вернуть нельзя.")
        }
        .sheet(isPresented: $choosing, onDismiss: {
            // PDF открывается после закрытия списка
            guard let pick = chosen else { return }
            chosen = nil
            attempt { pdf = try store.exportPDF(object, pick: pick) }
        }) {
            PdfOptions(files: files, hasRoof: store.roof(object.id) != nil) { chosen = $0 }
        }
        .sheet(item: $building, onDismiss: { store.reload() }) { FloorScreen(object: object, floor: $0.id) }
        .fullScreenCover(isPresented: Binding(get: { model3D != nil }, set: { if !$0 { model3D = nil } })) {
            if let model3D { SceneScreen(file: model3D) }
        }
        .onAppear { store.reload() }
        .fullScreenCover(isPresented: $scanning, onDismiss: finishScan) {
            ScanScreen(name: "Комната \(files.filter { !$0.outside }.count + 1)") { scanned = $0 }
        }
        .fullScreenCover(isPresented: $walking, onDismiss: finishWalk) {
            OutsideScreen(name: files.contains { $0.outside } ? "Строение \(files.filter { $0.outside }.count + 1)" : "Дом") { walked = $0 }
        }
        .sheet(item: $share) { ActivityView(url: $0.url) }
        .alert("Готово", isPresented: Binding(get: { info != nil }, set: { if !$0 { info = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(info ?? "") }
        .alert("Не получилось", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private var inside: some View {
        let rooms = files.filter { !$0.outside }
        return List {
            ForEach(Floors.all.filter { n in rooms.contains { $0.floor == n } }, id: \.self) { n in
                let list = rooms.filter { $0.floor == n }
                Section {
                    ForEach(list) { room in
                        row(room).swipeActions(edge: .leading) {
                            Button("Из скана заново") { rebuild(room) }.tint(.blue)
                        }
                    }
                } header: {
                    HStack {
                        Text(Floors.name(n) + ", " + area(list.reduce(0) { $0 + $1.area }))
                        Spacer()
                        Menu("Общий план") {
                            Button("Собрать комнаты", systemImage: "square.split.2x2") { building = FloorID(id: n) }
                            Button("Обновить из сканов", systemImage: "arrow.clockwise") {
                                attempt {
                                    let count = try store.refreshFloor(object, floor: n)
                                    info = "Комнат из сканов: \(count). Промеры, имена и стыковки сохранены."
                                }
                            }
                            Button("DXF одним чертежом", systemImage: "square.and.arrow.up") {
                                attempt { share = ShareFile(url: try store.exportFloor(object, floor: n)) }
                            }
                        }
                        .font(.footnote)
                    }
                }
            }
        }
        .overlay {
            if rooms.isEmpty {
                ContentUnavailableView("Комнат пока нет", systemImage: "square.dashed",
                                       description: Text("Выберите этаж, нажмите «Сканировать» и обойдите комнату вдоль стен."))
            }
        }
        .safeAreaInset(edge: .bottom) {
            HStack {
                Picker("Этаж", selection: $floor) {
                    ForEach(Floors.all, id: \.self) { Text(Floors.name($0)).tag($0) }
                }
                big("Сканировать", "viewfinder") {
                    guard RoomCaptureSession.isSupported else { error = "Для сканирования нужен iPhone или iPad с лидаром."; return }
                    camera { scanning = true }
                }
            }
            .padding()
            .background(.bar)
        }
    }

    private var outside: some View {
        let list = files.filter(\.outside)
        return List { ForEach(list) { row($0) } }
            .overlay {
                if list.isEmpty {
                    ContentUnavailableView("Дом снаружи не обмерен", systemImage: "house",
                                           description: Text("Обойдите дом, отмечая углы у земли. На каждой стене можно сразу снять окна, двери, карниз и конёк."))
                }
            }
            .safeAreaInset(edge: .bottom) {
                big("Обмерить снаружи", "figure.walk") {
                    guard OutsideSession.isSupported else { error = "На этом телефоне нет ARKit."; return }
                    camera { walking = true }
                }
                .padding()
                .background(.bar)
            }
    }

    private func row(_ room: RoomFile) -> some View {
        Button { open(room) } label: {
            HStack(spacing: 12) {
                PlanIcon(polys: store.icons[room.id], size: 52)
                Text(room.name).foregroundStyle(.primary)
                Spacer()
                Text(area(room.area)).foregroundStyle(.secondary).monospacedDigit()
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .swipeActions(edge: .trailing) {
            Button("Удалить", role: .destructive) { store.delete(room.id) }
        }
    }

    private func big(_ title: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Label(title, systemImage: icon).frame(maxWidth: .infinity) }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
    }

    private func area(_ v: Double) -> String { String(format: "%.2f м²", locale: Locale(identifier: "ru_RU"), v) }

    private func attempt(_ body: () throws -> Void) {
        do { try body() } catch { self.error = error.localizedDescription }
    }

    private func camera(_ go: @escaping () -> Void) {
        AVCaptureDevice.requestAccess(for: .video) { ok in
            DispatchQueue.main.async {
                if ok { go() } else { error = "Нет доступа к камере. Включите его: Настройки → Обмер → Камера." }
            }
        }
    }

    // Итоги съёмки разбираются после закрытия экрана камеры, иначе сообщение не покажется.
    private func finishScan() {
        guard let result = scanned else { return }
        scanned = nil
        add(result.input, usdz: result.usdz, floor: floor)
    }

    private func rebuild(_ room: RoomFile) {
        attempt {
            let n = try store.refresh(room)
            info = "Комнат из этого скана: \(n). Промеры, имена и стыковки сохранены."
        }
    }

    private func add(_ scan: ScanInput, usdz: URL?, floor: Int) {
        do {
            let made = try store.create(try Core.shared.models(from: scan), object: object.id, floor: floor, scan: scan, usdz: usdz)
            if made.count == 1 {
                open(made[0])
            } else {
                info = "Комнат в скане: \(made.count) (" + made.map(\.name).joined(separator: ", ") + "). Все вместе — «Общий план» над списком."
            }
        } catch {
            store.keepFailed(scan)
            self.error = error.localizedDescription
        }
    }

    private func finishWalk() {
        guard let input = walked else { return }
        walked = nil
        do {
            let made = try store.create([try Core.shared.outside(input)], object: object.id, floor: nil, scan: nil, usdz: nil)
            if let file = made.first { open(file) }
        } catch {
            store.keepFailed(input)
            self.error = error.localizedDescription
        }
    }
}
