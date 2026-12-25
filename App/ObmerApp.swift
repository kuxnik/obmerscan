import SwiftUI

@main
struct ObmerApp: App {
    @StateObject private var store = Store()
    var body: some Scene {
        WindowGroup { ObjectList().environmentObject(store) }
    }
}

struct ObjectList: View {
    @EnvironmentObject private var store: Store
    @State private var path = NavigationPath()
    @State private var naming = false
    @State private var renaming: ObjectInfo? = nil
    @State private var deleting: ObjectInfo? = nil
    @State private var name = ""
    @State private var error: String? = nil

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(store.objects) { object in
                    NavigationLink(value: object) {
                        HStack(spacing: 14) {
                            PlanIcon(polys: store.icons[object.id], size: 72)
                            VStack(alignment: .leading) {
                                Text(object.name)
                                Text(summary(object)).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .contextMenu {
                        Button("Переименовать", systemImage: "pencil") { name = object.name; renaming = object }
                        Button("Удалить проект", systemImage: "trash", role: .destructive) { deleting = object }
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Удалить") { deleting = object }.tint(.red)
                        Button("Имя") { name = object.name; renaming = object }.tint(.blue)
                    }
                }
            }
            .overlay {
                if store.objects.isEmpty {
                    ContentUnavailableView("Объектов пока нет", systemImage: "building.2",
                                           description: Text("Объект — это дом, квартира или театр. Внутри него комнаты по этажам, обмер снаружи и крыша."))
                }
            }
            .navigationTitle("Обмер")
            .navigationDestination(for: ObjectInfo.self) { object in
                ObjectScreen(object: object) { path.append($0) }
            }
            .navigationDestination(for: RoomFile.self) { RoomScreen(file: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Пример", action: demo) }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Новый объект", systemImage: "plus") { name = ""; naming = true }
                }
            }
            .onAppear { store.reload() }
        }
        .alert("Новый объект", isPresented: $naming) {
            TextField("Дом, квартира, театр", text: $name)
            Button("Создать") { attempt { path.append(try store.addObject(name.isEmpty ? "Объект" : name)) } }
            Button("Отмена", role: .cancel) {}
        }
        .alert("Имя объекта", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { object in
            TextField("Название", text: $name)
            Button("Сохранить") { if !name.isEmpty { attempt { try store.renameObject(object.id, to: name) } } }
            Button("Отмена", role: .cancel) {}
        }
        .alert("Удалить проект?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { object in
            Button("Удалить", role: .destructive) { store.deleteObject(object.id) }
            Button("Отмена", role: .cancel) {}
        } message: { object in
            Text("«\(object.name)» и все его обмеры удалятся без возможности вернуть.")
        }
        .alert("Не получилось", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func summary(_ object: ObjectInfo) -> String {
        let files = store.rooms.filter { $0.object == object.id }
        let rooms = files.filter { !$0.outside }
        var parts = ["комнат: \(rooms.count)"]
        if !rooms.isEmpty { parts.append(String(format: "%.1f м²", locale: Locale(identifier: "ru_RU"), rooms.reduce(0) { $0 + $1.area })) }
        if files.contains(where: \.outside) { parts.append("снаружи обмерен") }
        return parts.joined(separator: ", ")
    }

    private func demo() {
        attempt {
            let object = try store.addObject("Пример")
            _ = try store.create([try Core.shared.demo()], object: object.id, floor: 1, scan: nil, usdz: nil)
            path.append(object)
        }
    }

    private func attempt(_ body: () throws -> Void) {
        do { try body() } catch { self.error = error.localizedDescription }
    }
}
