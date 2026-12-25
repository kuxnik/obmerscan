import SwiftUI

struct RoofTab: View {
    var object: ObjectInfo
    @EnvironmentObject private var store: Store
    @State private var roof: RoofModel? = nil
    @State private var plan: RoofPlan? = nil
    @State private var error: String? = nil
    @State private var share: ShareFile? = nil

    var body: some View {
        Group {
            if roof != nil {
                form
            } else {
                ContentUnavailableView {
                    Label("Крыши пока нет", systemImage: "house")
                } description: {
                    Text("Размеры возьму из обмера снаружи, если он есть. Недостающее введёте вручную.")
                } actions: {
                    Button("Добавить крышу", action: create).buttonStyle(.borderedProminent)
                }
            }
        }
        .onAppear {
            guard roof == nil, let saved = store.roof(object.id) else { return }
            roof = saved
            rebuild(save: false)
        }
        .sheet(item: $share) { ActivityView(url: $0.url) }
    }

    private var form: some View {
        VStack(spacing: 0) {
            if let plan {
                PlanCanvas(prims: plan.prims, bounds: plan.bounds)
                    .containerRelativeFrame(.vertical) { h, _ in h * 0.32 }
            }
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                if let plan {
                    ForEach(plan.warnings, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                }
                Section {
                    Picker("Тип", selection: bind(\.kind, .gable)) {
                        ForEach(RoofKind.allCases) { Text($0.title).tag($0) }
                    }
                    MMField(title: "Длина дома", value: number(\.L))
                    MMField(title: "Ширина дома", value: number(\.W))
                    if roof?.kind != .flat { MMField(title: "Конёк над стенами", value: number(\.rise)) }
                    MMField(title: "Свес", value: number(\.over))
                } header: { Text("Размеры") } footer: {
                    Text("Конёк идёт вдоль длины. Пока только прямоугольный дом: для Г-образного разбейте крышу на части.")
                }
                if let plan {
                    Section("Расчёт") {
                        LabeledContent("Площадь кровли", value: text(plan.area, 1) + " м²")
                        if roof?.kind != .flat {
                            LabeledContent("Уклон", value: text(plan.angle, 1) + "° (" + text(plan.percent, 0) + "%)")
                            LabeledContent("Скат со свесом", value: "\(Int(plan.rafter)) мм")
                        }
                        if plan.ridge > 0 { LabeledContent("Конёк", value: "\(Int(plan.ridge)) мм") }
                        if plan.hip > 0 { LabeledContent("Диагональное ребро", value: "\(Int(plan.hip)) мм") }
                    }
                    Button("DXF для ZWCAD", systemImage: "square.and.arrow.up", action: export)
                }
            }
        }
    }

    private func bind<T>(_ key: WritableKeyPath<RoofModel, T>, _ empty: T) -> Binding<T> {
        Binding(get: { roof?[keyPath: key] ?? empty }, set: { value in
            roof?[keyPath: key] = value
            rebuild(save: true)
        })
    }

    private func number(_ key: WritableKeyPath<RoofModel, Double>) -> Binding<Double?> {
        Binding(get: { roof?[keyPath: key] }, set: { value in
            guard roof?[keyPath: key] != value ?? 0 else { return }
            roof?[keyPath: key] = value ?? 0
            rebuild(save: true)
        })
    }

    private func create() {
        var r = RoofModel()
        r.name = object.name
        if let file = store.rooms.last(where: { $0.object == object.id && $0.outside }),
           let model = try? store.load(file.id), let plan = try? Core.shared.plan(model) {
            let xs = plan.corners.map { $0[0] }, ys = plan.corners.map { $0[1] }
            let a = (xs.max() ?? 0) - (xs.min() ?? 0), b = (ys.max() ?? 0) - (ys.min() ?? 0)
            r.L = max(a, b)
            r.W = min(a, b)
            if let ridge = model.ridge, ridge > plan.height { r.rise = (ridge - plan.height).rounded() }
        }
        roof = r
        rebuild(save: true)
    }

    private func rebuild(save: Bool) {
        guard let roof else { return }
        do {
            plan = try Core.shared.roof(roof)
            error = nil
            if save { try store.saveRoof(roof, object: object.id) }
        } catch {
            plan = nil
            self.error = error.localizedDescription
        }
    }

    private func export() {
        guard let roof else { return }
        do { share = ShareFile(url: try store.exportRoof(roof, object: object)) } catch { self.error = error.localizedDescription }
    }

    private func text(_ v: Double, _ n: Int) -> String { String(format: "%.\(n)f", locale: Locale(identifier: "ru_RU"), v) }
}
