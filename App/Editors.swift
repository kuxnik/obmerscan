import SwiftUI

/// Поле целых миллиметров. Пустое поле — nil.
struct MMField: View {
    var title: String
    @Binding var value: Double?
    var prompt: String = ""
    @State private var text = ""

    var body: some View {
        LabeledContent(title) {
            HStack(spacing: 4) {
                TextField(prompt, text: $text)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                Text("мм").foregroundStyle(.secondary)
            }
        }
        .onAppear { text = value.map { String(Int($0.rounded())) } ?? "" }
        .onChange(of: text) { _, new in
            let digits = String(new.filter { ("0"..."9").contains($0) }.prefix(6))
            if digits != new { text = digits }
            value = Double(digits)
        }
    }
}

private struct EditorFrame<Content: View>: View {
    var title: String
    var canSave = true
    var save: () -> Void
    @ViewBuilder var content: Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { content }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Сохранить") { save(); dismiss() }.disabled(!canSave)
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

struct HeightEditor: View {
    @State var value: Measure
    var onSave: (Measure) -> Void

    var body: some View {
        EditorFrame(title: "Высота", canSave: value.meas != 0, save: { onSave(value) }) {
            Section {
                MMField(title: "Промер", value: $value.meas, prompt: "\(Int(value.scan.rounded()))")
            } footer: {
                Text("По скану \(Int(value.scan.rounded())) мм. Пустое поле — взять размер со скана.")
            }
        }
    }
}

struct WallEditor: View {
    var number: Int
    var outside = false
    @State var wall: Wall
    var current: Double
    var onSave: (Wall, Bool) -> Void
    @State private var all = false

    var body: some View {
        EditorFrame(title: "Стена \(number)", canSave: wall.meas != 0, save: { onSave(wall, all) }) {
            Section {
                MMField(title: "Длина с рулетки", value: $wall.meas, prompt: "\(Int(current.rounded()))")
            } footer: {
                Text((outside ? "От угла до угла снаружи." : "От угла до угла внутри комнаты.") + " По скану \(Int(wall.scan.rounded())) мм, на плане сейчас \(Int(current.rounded())) мм. Пустое поле — вернуть размер со скана.")
            }
            Section {
                MMField(title: "Толщина стены", value: $wall.t, prompt: "200")
                Toggle("Для всех стен", isOn: $all)
            } footer: {
                Text("Сканер её не видит. Измерьте в дверном или оконном проёме.")
            }
        }
    }
}

struct OpeningEditor: View {
    var walls: [String]
    var outside: Bool
    var onSave: (Opening?) -> Void
    @State private var o: Opening
    @State private var off: Double? = nil
    @State private var w: Double? = nil
    @State private var h: Double? = nil
    @State private var sill: Double? = nil
    @Environment(\.dismiss) private var dismiss

    init(opening: Opening, walls: [String], outside: Bool, onSave: @escaping (Opening?) -> Void) {
        self.walls = walls
        self.outside = outside
        self.onSave = onSave
        _o = State(initialValue: opening)
        _off = State(initialValue: opening.off)
        _w = State(initialValue: opening.w)
        _h = State(initialValue: opening.h)
        _sill = State(initialValue: opening.sill)
    }

    var body: some View {
        EditorFrame(title: "Проём", canSave: (w ?? 0) > 0 && (h ?? 0) > 0, save: save) {
            Section {
                Picker("Тип", selection: $o.kind) {
                    ForEach(OpeningKind.allCases) { Text($0.title).tag($0) }
                }
                Picker("Стена", selection: $o.wall) {
                    ForEach(Array(walls.enumerated()), id: \.element) { i, id in Text("\(i + 1)").tag(id) }
                }
            }
            Section {
                MMField(title: "От левого угла", value: $off)
                MMField(title: "Ширина", value: $w)
                MMField(title: "Высота", value: $h)
                MMField(title: "Низ от пола", value: $sill)
                Toggle("Проверено рулеткой", isOn: $o.checked)
            } footer: {
                Text(outside ? "Левый угол — если стоять на улице лицом к стене." : "Левый угол — если стоять внутри комнаты лицом к стене.")
            }
            if o.kind == .door {
                Section("Дверь") {
                    Picker("Петли", selection: $o.hinge) {
                        Text("Слева").tag("start")
                        Text("Справа").tag("end")
                    }
                    Picker("Открывается", selection: $o.swing) {
                        Text(outside ? "В дом" : "В комнату").tag("in")
                        Text("Наружу").tag("out")
                    }
                }
            }
            Button("Удалить проём", role: .destructive) { onSave(nil); dismiss() }
        }
    }

    private func save() {
        o.off = off ?? 0
        o.w = w ?? o.w
        o.h = h ?? o.h
        o.sill = sill ?? 0
        onSave(o)
    }
}
