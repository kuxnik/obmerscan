import SwiftUI

/// Дверь или проём комнаты для стыковки.
struct DoorRef: Identifiable, Hashable {
    var room: String
    var roomName: String
    var opening: String
    var mark: String
    var width: Double
    var id: String { room + "/" + opening }
    var title: String { "\(roomName), \(mark), \(Int(width)) мм" }
}

/// Сборка этажа: куски из разных сканов соединяются по общей двери.
struct FloorScreen: View {
    var object: ObjectInfo
    var floor: Int
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var plan: FloorPlan? = nil
    @State private var error: String? = nil
    @State private var joining: Piece? = nil

    struct Piece: Identifiable {
        var id: String
        var rooms: [String]
    }

    private var rooms: [RoomFile] { store.rooms.filter { $0.object == object.id && !$0.outside && $0.floor == floor } }
    private func name(_ id: String) -> String { store.rooms.first { $0.id == id }?.name ?? "?" }

    private var joins: [(room: String, join: RoomJoin)] {
        rooms.flatMap { file in ((try? store.load(file.id))?.joins ?? []).map { (file.id, $0) } }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let plan {
                    PlanCanvas(prims: plan.prims, bounds: plan.bounds)
                        .containerRelativeFrame(.vertical) { h, _ in h * 0.5 }
                }
                list
            }
            .navigationTitle(Floors.name(floor))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Готово") { dismiss() } } }
        }
        .onAppear(perform: rebuild)
        .sheet(item: $joining, onDismiss: rebuild) { piece in
            JoinSheet(own: doors(piece.rooms), other: doors(rooms.map(\.id).filter { !piece.rooms.contains($0) })) { a, b in
                attempt { try store.change(a.room) { $0.joins = ($0.joins ?? []) + [RoomJoin(own: a.opening, to: b.room, other: b.opening)] } }
            }
        }
    }

    private var list: some View {
        List {
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
            if let plan {
                ForEach(plan.warnings, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                if plan.pieces.count > 1 {
                    Section {
                        ForEach(plan.pieces.map { Piece(id: $0.joined(separator: "|"), rooms: $0) }) { piece in
                            HStack {
                                Text(piece.rooms.map(name).joined(separator: ", "))
                                Spacer()
                                Button("Пристыковать") { joining = piece }.buttonStyle(.borderless)
                            }
                        }
                    } header: { Text("Отдельные части: \(plan.pieces.count)") } footer: {
                        Text("Выберите часть и укажите дверь, которая видна и из неё, и из соседней комнаты.")
                    }
                } else {
                    Section { Label("Этаж собран в один план", systemImage: "checkmark.circle").foregroundStyle(.green) }
                }
            }
            let made = joins
            if !made.isEmpty {
                Section {
                    ForEach(made, id: \.join) { item in
                        HStack {
                            Text(name(item.room) + " — " + name(item.join.to))
                            Spacer()
                            Button("Разъединить", role: .destructive) {
                                attempt { try store.change(item.room) { m in m.joins?.removeAll { $0 == item.join } } }
                                rebuild()
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                } header: { Text("Стыковки по дверям") } footer: {
                    Text("Толщина стены в месте стыковки берётся из свойств стены, иначе условно 200 мм.")
                }
            }
        }
    }

    private func doors(_ ids: [String]) -> [DoorRef] {
        ids.flatMap { id -> [DoorRef] in
            guard let model = try? store.load(id), let plan = try? Core.shared.plan(model) else { return [] }
            return plan.openings.filter { $0.kind != .window }.map {
                DoorRef(room: id, roomName: model.name, opening: $0.id, mark: $0.mark, width: $0.w)
            }
        }
    }

    private func rebuild() {
        do {
            plan = try store.floorPlan(object, floor: floor)
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func attempt(_ body: () throws -> Void) {
        do { try body() } catch { self.error = error.localizedDescription }
    }
}

private struct JoinSheet: View {
    var own: [DoorRef]
    var other: [DoorRef]
    var onSave: (DoorRef, DoorRef) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var a: DoorRef? = nil
    @State private var b: DoorRef? = nil

    /// Сначала двери, ближайшие по ширине.
    private var sorted: [DoorRef] {
        guard let a else { return other }
        return other.sorted { abs($0.width - a.width) < abs($1.width - a.width) }
    }

    var body: some View {
        NavigationStack {
            List {
                if own.isEmpty || other.isEmpty {
                    Label("Нет дверей для стыковки. Откройте комнату и нажмите «Добавить проём» там, где дверь на самом деле.", systemImage: "exclamationmark.triangle")
                }
                Section("Дверь этой части") { ForEach(own) { row($0, $a) } }
                Section {
                    ForEach(sorted) { row($0, $b) }
                } header: { Text("Та же дверь с другой стороны") } footer: {
                    Text("Первыми стоят самые близкие по ширине. Номера дверей видны на планах комнат.")
                }
                if let a, let b, abs(a.width - b.width) > 100 {
                    Label("Ширина отличается на \(Int(abs(a.width - b.width))) мм. Точно одна и та же дверь?", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                }
            }
            .navigationTitle("Стыковка")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Соединить") {
                        if let a, let b { onSave(a, b) }
                        dismiss()
                    }
                    .disabled(a == nil || b == nil)
                }
            }
        }
        .onAppear { if own.count == 1 { a = own[0] } }
    }

    private func row(_ door: DoorRef, _ pick: Binding<DoorRef?>) -> some View {
        Button { pick.wrappedValue = door } label: {
            HStack {
                Text(door.title).foregroundStyle(.primary)
                Spacer()
                if pick.wrappedValue == door { Image(systemName: "checkmark").foregroundStyle(.tint) }
            }
            .contentShape(Rectangle())
        }
    }
}

/// Выбор листов PDF: общий обмерный лист всегда первый, остальное — по запросу.
struct PdfOptions: View {
    var files: [RoomFile]
    var hasRoof: Bool
    var onDone: (PdfPick) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var pick = PdfPick()

    private var rooms: [RoomFile] { files.filter { !$0.outside } }
    private var hasOutside: Bool { files.contains(where: \.outside) }
    private var empty: Bool {
        (rooms.isEmpty || (!pick.floor && pick.rooms.isEmpty && pick.walls.isEmpty)) && !pick.outside && !pick.facades && !pick.roof
    }

    var body: some View {
        NavigationStack {
            Form {
                if !rooms.isEmpty {
                    Section {
                        Toggle("Обмерный лист", isOn: $pick.floor)
                    } footer: { Text("Все комнаты этажа одним чертежом с размерами. По листу на этаж.") }
                    Section("Каждая комната отдельно") {
                        if rooms.count > 1 { line("Все комнаты", Set(rooms.map(\.id))).fontWeight(.semibold) }
                        ForEach(rooms) { line($0.name, [$0.id]) }
                    }
                }
                if hasOutside || hasRoof {
                    Section("Дом") {
                        if hasOutside {
                            Toggle("План снаружи", isOn: $pick.outside)
                            Toggle("Фасады", isOn: $pick.facades)
                        }
                        if hasRoof { Toggle("Крыша", isOn: $pick.roof) }
                    }
                }
            }
            .navigationTitle("Листы PDF")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Создать") { onDone(pick); dismiss() }.disabled(empty)
                }
            }
        }
        .onAppear { if rooms.isEmpty { pick.outside = hasOutside; pick.roof = hasRoof } }
    }

    private func line(_ title: String, _ ids: Set<String>) -> some View {
        HStack {
            Text(title)
            Spacer()
            Toggle("План", isOn: member(\.rooms, ids)).toggleStyle(.button)
            Toggle("Развёртки", isOn: member(\.walls, ids)).toggleStyle(.button)
        }
        .buttonStyle(.borderless)
        .font(.callout)
    }

    private func member(_ key: WritableKeyPath<PdfPick, Set<String>>, _ ids: Set<String>) -> Binding<Bool> {
        Binding(get: { ids.isSubset(of: pick[keyPath: key]) }, set: { on in
            if on { pick[keyPath: key].formUnion(ids) } else { pick[keyPath: key].subtract(ids) }
        })
    }
}
