import QuickLook
import SwiftUI

private enum Editing: Identifiable {
    case wall(String), opening(String), height
    var id: String {
        switch self {
        case .wall(let s): return "w" + s
        case .opening(let s): return "o" + s
        case .height: return "h"
        }
    }
}

struct ShareFile: Identifiable {
    var url: URL
    var id: String { url.path }
}

struct RoomScreen: View {
    var file: RoomFile
    @EnvironmentObject private var store: Store
    @State private var model: RoomModel? = nil
    @State private var plan: Plan? = nil
    @State private var error: String? = nil
    @State private var editing: Editing? = nil
    @State private var selected: String? = nil
    @State private var share: ShareFile? = nil
    @State private var look = 0
    @State private var asking = false
    @State private var pdf: URL? = nil

    var body: some View {
        Group {
            if let model, let plan {
                content(model, plan)
            } else if let error {
                ContentUnavailableView("Не открылось", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView()
            }
        }
        .navigationTitle(model?.name ?? file.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Menu {
                Button("PDF с рамкой", systemImage: "doc.richtext") { asking = true }
                Button("DXF для ZWCAD", systemImage: "square.and.arrow.up") { exportDXF() }
                if let url = store.usdz(file.id) {
                    Button("3D-модель (USDZ)", systemImage: "cube") { share = ShareFile(url: url) }
                }
            } label: {
                Image(systemName: "square.and.arrow.up")
            }
            .disabled(model == nil)
            .accessibilityLabel("Экспорт")
        }
        .onAppear(perform: open)
        .sheet(item: $editing, onDismiss: { selected = nil }) { item in
            if let model { sheet(item, model) }
        }
        .sheet(item: $share) { ActivityView(url: $0.url) }
        .quickLookPreview($pdf)
        .confirmationDialog("Что напечатать?", isPresented: $asking, titleVisibility: .visible) {
            Button("Только план") { exportPDF(sides: false) }
            Button(model?.isOutside == true ? "План и фасады" : "План и развёртки") { exportPDF(sides: true) }
            Button("Отмена", role: .cancel) {}
        }
        .alert("Ошибка", isPresented: Binding(get: { error != nil && model != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    @ViewBuilder
    private func content(_ model: RoomModel, _ plan: Plan) -> some View {
        VStack(spacing: 0) {
            Picker("Вид", selection: $look) {
                Text("План").tag(0)
                Text(model.isOutside ? "Фасады" : "Развёртки").tag(1)
                Text("3D").tag(2)
            }
            .pickerStyle(.segmented)
            .padding(8)
            Group {
                if look == 2 {
                    if let scene = try? Core.shared.scene(Store.single(model)) { SceneBox(scene: scene) }
                } else if look == 1 {
                    PlanCanvas(prims: plan.facade, bounds: plan.facadeBounds)
                } else {
                    PlanCanvas(prims: plan.prims, bounds: plan.bounds, walls: plan.walls, selected: selected) { id in edit(id) }
                }
            }
            .containerRelativeFrame(.vertical) { h, _ in h * 0.42 }
            Divider()
            List {
                if !plan.warnings.isEmpty {
                    Section("Проверьте") {
                        ForEach(Array(plan.warnings.enumerated()), id: \.offset) { _, text in
                            Label(text, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                        }
                    }
                }
                Section(model.isOutside ? "Дом снаружи" : "Помещение") {
                    TextField("Название", text: Binding(
                        get: { self.model?.name ?? "" },
                        set: { value in change { $0.name = value } }))
                    LabeledContent("Площадь", value: format(plan.area, 2) + " м²")
                    LabeledContent("Периметр", value: format(plan.perimeter, 2) + " м")
                    LabeledContent("Стены без проёмов", value: format(plan.wallArea, 1) + " м²")
                    Button { editing = .height } label: {
                        row(model.isOutside ? "Высота стен" : "Высота", mm(plan.height), plan.heightMeasured)
                    }
                    if !model.isOutside {
                        Picker("Этаж", selection: Binding(
                            get: { self.model?.floor ?? 1 },
                            set: { value in change { $0.floor = value } })) {
                            ForEach(Floors.all, id: \.self) { Text(Floors.name($0)).tag($0) }
                        }
                    }
                    Picker("Масштаб чертежа", selection: Binding(
                        get: { self.model?.scale ?? 50 },
                        set: { value in change { $0.scale = value } })) {
                        ForEach([20.0, 25, 50, 100, 200], id: \.self) { Text("1:\(Int($0))").tag($0) }
                    }
                }
                Section {
                    ForEach(plan.walls) { w in
                        Button { edit(w.id) } label: { row("Стена \(w.n)", mm(w.len), w.measured) }
                    }
                } header: { Text("Стены") } footer: {
                    Text("Галочка — размер введён с рулетки. Остальные стены подстраиваются сами.")
                }
                if plan.diagonals.count == 2 {
                    Section {
                        LabeledContent("Угол стен 4–1 → 2–3", value: mm(plan.diagonals[0]))
                        LabeledContent("Угол стен 3–4 → 1–2", value: mm(plan.diagonals[1]))
                    } header: { Text("Контрольные диагонали") } footer: {
                        Text("Измерьте рулеткой. Если отличаются, углы комнаты не прямые.")
                    }
                }
                Section("Проёмы") {
                    ForEach(plan.openings) { o in
                        Button { editing = .opening(o.id) } label: {
                            row("\(o.mark) · стена \(o.wallN)", "\(Int(o.w)) × \(Int(o.h))", o.checked)
                        }
                    }
                    Button("Добавить проём", systemImage: "plus", action: addOpening)
                }
            }
        }
    }

    private func row(_ title: String, _ value: String, _ done: Bool) -> some View {
        HStack {
            Text(title).foregroundStyle(.primary)
            Spacer()
            Text(value).foregroundStyle(.secondary).monospacedDigit()
            Image(systemName: done ? "checkmark.circle.fill" : "circle.dashed")
                .foregroundStyle(done ? .green : .secondary)
                .accessibilityLabel(done ? "проверено" : "по скану")
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func sheet(_ item: Editing, _ model: RoomModel) -> some View {
        switch item {
        case .height:
            HeightEditor(value: model.height) { v in change { $0.height = v } }
        case .wall(let id):
            if let i = model.walls.firstIndex(where: { $0.id == id }) {
                WallEditor(number: i + 1, outside: model.isOutside, wall: model.walls[i], current: plan?.walls[i].len ?? 0) { w, all in
                    change { m in
                        m.walls[i] = w
                        if all { for j in m.walls.indices { m.walls[j].t = w.t } }
                    }
                }
            }
        case .opening(let id):
            if let i = model.openings.firstIndex(where: { $0.id == id }) {
                OpeningEditor(opening: current(model.openings[i]), walls: model.walls.map(\.id), outside: model.isOutside) { result in
                    change { m in
                        if let result { m.openings[i] = stored(result, in: m) } else { m.openings.remove(at: i) }
                    }
                }
            }
        }
    }

    /// Непроверенный проём на плане мог сдвинуться вместе со стеной: в форму идёт то, что видно.
    private func current(_ o: Opening) -> Opening {
        var copy = o
        if let p = plan?.openings.first(where: { $0.id == o.id }) { copy.off = p.off }
        return copy
    }

    /// Обратное к current: положение непроверенного проёма хранится по длине стены со скана.
    private func stored(_ o: Opening, in m: RoomModel) -> Opening {
        guard !o.checked, let wall = m.walls.first(where: { $0.id == o.wall }),
              let len = plan?.walls.first(where: { $0.id == o.wall })?.len, len > 0 else { return o }
        var copy = o
        copy.off = (o.off + o.w / 2) * wall.scan / len - o.w / 2
        return copy
    }

    private func edit(_ id: String) {
        selected = id
        editing = .wall(id)
    }

    private func addOpening() {
        guard let wall = model?.walls.first else { return }
        let o = Opening(id: UUID().uuidString, wall: wall.id, kind: .door, off: 100, w: 900, h: 2100,
                        sill: 0, checked: false, hinge: "start", swing: "in")
        change { $0.openings.append(o) }
        editing = .opening(o.id)
    }

    private func open() {
        guard model == nil else { return }
        do {
            let m = try store.load(file.id)
            plan = try Core.shared.plan(m)
            model = m
        } catch { self.error = error.localizedDescription }
    }

    /// Правка применяется, только если план после неё строится.
    private func change(_ body: (inout RoomModel) -> Void) {
        guard var m = model else { return }
        body(&m)
        do {
            plan = try Core.shared.plan(m)
            model = m
            try store.save(m, id: file.id)
        } catch { self.error = error.localizedDescription }
    }

    private func exportPDF(sides: Bool) {
        guard let model else { return }
        do { pdf = try store.exportPDF(model, id: file.id, sides: sides) } catch { self.error = error.localizedDescription }
    }

    private func exportDXF() {
        guard let model else { return }
        do { share = ShareFile(url: try store.exportDXF(model, id: file.id)) } catch { self.error = error.localizedDescription }
    }

    private func format(_ v: Double, _ n: Int) -> String {
        String(format: "%.\(n)f", locale: Locale(identifier: "ru_RU"), v)
    }
    private func mm(_ v: Double) -> String { "\(Int(v.rounded())) мм" }
}

struct ActivityView: UIViewControllerRepresentable {
    var url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
