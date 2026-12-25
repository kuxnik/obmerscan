import ARKit
import SceneKit
import SwiftUI

enum OutsideMode: String, CaseIterable, Identifiable {
    case corner, window, door, eave, ridge
    var id: String { rawValue }
    var title: String {
        switch self {
        case .corner: return "Угол"
        case .window: return "Окно"
        case .door: return "Дверь"
        case .eave: return "Карниз"
        case .ridge: return "Конёк"
        }
    }
}

/// Обмер снаружи: углы ставятся на землю, а окна, карниз и конёк снимаются прицеливанием —
/// луч камеры пересекается с плоскостью стены, поэтому дальность лидара не мешает.
@MainActor
final class OutsideSession: NSObject, ObservableObject {
    struct Opening {
        var id = UUID().uuidString
        var kind: OutsideMode
        var wall: Int
        var a: SIMD2<Float>     // вдоль стены, высота
        var b: SIMD2<Float>
    }
    private struct Hit {
        var wall: Int
        var along: Float
        var y: Float
        var point: SIMD3<Float>
    }
    private enum Step { case corner, opening, eave(Float?), ridge(Float?), close }

    let view = ARSCNView(frame: .zero)
    @Published var points: [SIMD3<Float>] = []
    @Published var closing: SIMD3<Float>? = nil
    @Published var closed = false
    @Published var openings: [Opening] = []
    @Published var eave: Float? = nil
    @Published var ridge: Float? = nil
    @Published var message = "Наведите перекрестие на угол дома у земли и нажмите «Отметить»."
    @Published var half = false
    private var first: Hit? = nil
    private var history: [Step] = []
    private let marks = SCNNode()

    static var isSupported: Bool { ARWorldTrackingConfiguration.isSupported }

    func start() {
        let config = ARWorldTrackingConfiguration()
        config.planeDetection = [.horizontal, .vertical]
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) { config.sceneReconstruction = .mesh }
        view.automaticallyUpdatesLighting = true
        view.scene.rootNode.addChildNode(marks)
        view.session.run(config, options: [.resetTracking, .removeExistingAnchors])
        UIApplication.shared.isIdleTimerDisabled = true
    }

    func stop() {
        view.session.pause()
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private var center: CGPoint { CGPoint(x: view.bounds.midX, y: view.bounds.midY) }

    private var trackingGood: Bool {
        guard let state = view.session.currentFrame?.camera.trackingState else { return false }
        if case .normal = state { return true }
        message = "Телефон потерял положение. Поводите им медленно по фасаду и земле, затем повторите."
        return false
    }

    private func ground() -> SIMD3<Float>? {
        guard let query = view.raycastQuery(from: center, allowing: .estimatedPlane, alignment: .any),
              let hit = view.session.raycast(query).first else {
            message = "Поверхность не видна. Подойдите ближе и наведите на землю у самого угла."
            return nil
        }
        let c = hit.worldTransform.columns.3
        let p = SIMD3<Float>(c.x, c.y, c.z)
        if simd_distance(p, query.origin) > 5 {
            message = "До точки больше 5 м. Подойдите ближе, так точнее."
            return nil
        }
        return p
    }

    /// Стены, у которых уже есть оба угла.
    private var walls: [(SIMD3<Float>, SIMD3<Float>)] {
        guard points.count > 1 else { return [] }
        var list = (0..<(points.count - 1)).map { (points[$0], points[$0 + 1]) }
        if closed, let last = points.last { list.append((last, closing ?? points[0])) }
        return list
    }

    private func aim() -> Hit? {
        guard let query = view.raycastQuery(from: center, allowing: .estimatedPlane, alignment: .any) else { return nil }
        let o = query.origin, d = query.direction
        var best: (t: Float, hit: Hit)?
        for (i, wall) in walls.enumerated() {
            let v = SIMD3<Float>(wall.1.x - wall.0.x, 0, wall.1.z - wall.0.z)
            let len = simd_length(v)
            guard len > 0.05 else { continue }
            let u = v / len
            let n = SIMD3<Float>(-u.z, 0, u.x)
            let k = simd_dot(d, n)
            guard abs(k) > 0.05 else { continue }
            let t = simd_dot(wall.0 - o, n) / k
            guard t > 0.2, t < 60 else { continue }
            let p = o + d * t
            let along = simd_dot(p - wall.0, u)
            guard along > -0.3, along < len + 0.3 else { continue }
            if t < (best?.t ?? .infinity) {
                best = (t, Hit(wall: i, along: min(max(along, 0), len), y: p.y - points[0].y, point: p))
            }
        }
        if best == nil {
            message = walls.isEmpty ? "Сначала отметьте два угла стены." : "Стена не найдена. Наведите на стену, у которой уже отмечены оба угла."
        }
        return best?.hit
    }

    func mark(_ mode: OutsideMode) {
        guard trackingGood else { return }
        switch mode {
        case .corner:
            guard !closed else { message = "Контур уже замкнут. Чтобы добавить угол, нажмите «Отменить»."; return }
            guard let p = ground() else { return }
            if let last = points.last, simd_distance(last, p) < 0.1 { message = "Этот угол уже отмечен."; return }
            points.append(p)
            history.append(.corner)
            if points.count > 1 {
                let q = points[points.count - 2]
                message = "Стена \(points.count - 1): \(text(hypot(p.x - q.x, p.z - q.z))) м. Дальше следующий угол или окна этой стены."
            } else {
                message = "Первый угол есть, запомните его: в конце к нему нужно вернуться. Идите к следующему."
            }
        case .window, .door:
            guard let hit = aim() else { return }
            guard let start = first else {
                first = hit
                half = true
                message = "Теперь противоположный по диагонали угол этого проёма."
                draw()
                return
            }
            first = nil
            half = false
            guard start.wall == hit.wall else { message = "Углы попали на разные стены. Начните проём заново."; draw(); return }
            guard abs(start.along - hit.along) > 0.2, abs(start.y - hit.y) > 0.2 else { message = "Проём слишком мал. Начните заново."; draw(); return }
            openings.append(Opening(kind: mode, wall: hit.wall, a: SIMD2(start.along, start.y), b: SIMD2(hit.along, hit.y)))
            history.append(.opening)
            message = "\(mode.title): \(text(abs(start.along - hit.along))) × \(text(abs(start.y - hit.y))) м, стена \(hit.wall + 1)."
        case .eave:
            guard let hit = aim() else { return }
            guard hit.y > 0.5 else { message = "Слишком низко. Наведите на верх стены под карнизом."; return }
            history.append(.eave(eave))
            eave = hit.y
            message = "Верх стены: \(text(hit.y)) м от земли у первого угла."
        case .ridge:
            guard let hit = aim() else { return }
            guard hit.y > (eave ?? 0.5) else { message = "Конёк должен быть выше карниза. Наведите на верх фронтона."; return }
            history.append(.ridge(ridge))
            ridge = hit.y
            message = "Конёк: \(text(hit.y)) м от земли."
        }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        draw()
    }

    /// back = true — пользователь вернулся к первому углу и навёл на него: видна ошибка обхода.
    func close(back: Bool) {
        guard points.count > 2, !closed else { return }
        if back {
            guard trackingGood, let p = ground() else { return }
            let gap = hypot(p.x - points[0].x, p.z - points[0].z)
            guard gap < 1.5 else {
                message = "До первого угла по расчёту \(text(gap)) м. Наведите точно на него. Если вы уже на нём, обход сбился: лучше начать заново."
                return
            }
            closing = p
            message = "Контур замкнут, ошибка обхода \(Int((gap * 1000).rounded())) мм. Можно доснять окна, карниз и конёк."
        } else {
            message = "Контур замкнут без проверки. Сверьте длины стен рулеткой."
        }
        closed = true
        history.append(.close)
        draw()
    }

    func undo() {
        if first != nil { first = nil; half = false; message = "Первая точка проёма снята."; draw(); return }
        guard let step = history.popLast() else { return }
        switch step {
        case .corner:
            points.removeLast()
            openings.removeAll { $0.wall >= max(points.count - 1, 0) }
        case .opening: if !openings.isEmpty { openings.removeLast() }
        case .eave(let old): eave = old
        case .ridge(let old): ridge = old
        case .close:
            closed = false
            closing = nil
            openings.removeAll { $0.wall >= points.count - 1 }
        }
        message = "Последнее действие отменено."
        draw()
    }

    func input(name: String) -> OutsideInput {
        func list(_ p: SIMD3<Float>) -> [Double] { [Double(p.x), Double(p.y), Double(p.z)] }
        return OutsideInput(
            name: name,
            points: points.map(list),
            closing: closing.map(list),
            items: openings.map { o in
                OutsideItem(id: o.id, kind: o.kind.rawValue, wall: o.wall,
                            off: Double(min(o.a.x, o.b.x)), w: Double(abs(o.a.x - o.b.x)),
                            h: Double(abs(o.a.y - o.b.y)), sill: Double(max(min(o.a.y, o.b.y), 0)))
            },
            eave: eave.map(Double.init),
            ridge: ridge.map(Double.init))
    }

    private func text(_ v: Float) -> String { String(format: "%.2f", locale: Locale(identifier: "ru_RU"), Double(v)) }

    // MARK: метки в пространстве

    private func draw() {
        marks.childNodes.forEach { $0.removeFromParentNode() }
        for (i, p) in points.enumerated() { ball(p, i == 0 ? .systemGreen : .systemOrange, 0.04) }
        let list = walls
        for wall in list {
            line(wall.0, wall.1, .white)
            if let eave {
                let up = SIMD3<Float>(0, eave, 0), zero = points[0].y
                line(SIMD3(wall.0.x, zero, wall.0.z) + up, SIMD3(wall.1.x, zero, wall.1.z) + up, .systemYellow)
            }
        }
        for o in openings where o.wall < list.count {
            let w = list[o.wall]
            let v = SIMD3<Float>(w.1.x - w.0.x, 0, w.1.z - w.0.z)
            let u = v / max(simd_length(v), 0.001)
            func at(_ s: Float, _ y: Float) -> SIMD3<Float> {
                let p = w.0 + u * s
                return SIMD3(p.x, points[0].y + y, p.z)
            }
            let c = [at(o.a.x, o.a.y), at(o.b.x, o.a.y), at(o.b.x, o.b.y), at(o.a.x, o.b.y)]
            for i in 0..<4 { line(c[i], c[(i + 1) % 4], .systemCyan) }
        }
        if let first { ball(first.point, .systemCyan, 0.03) }
    }

    private func material(_ color: UIColor) -> SCNMaterial {
        let m = SCNMaterial()
        m.diffuse.contents = color
        m.lightingModel = .constant
        m.readsFromDepthBuffer = false
        return m
    }

    private func ball(_ p: SIMD3<Float>, _ color: UIColor, _ r: CGFloat) {
        let g = SCNSphere(radius: r)
        g.materials = [material(color)]
        let node = SCNNode(geometry: g)
        node.simdPosition = p
        marks.addChildNode(node)
    }

    private func line(_ a: SIMD3<Float>, _ b: SIMD3<Float>, _ color: UIColor) {
        let len = simd_distance(a, b)
        guard len > 0.01 else { return }
        let g = SCNCylinder(radius: 0.008, height: CGFloat(len))
        g.materials = [material(color)]
        let node = SCNNode(geometry: g)
        node.simdPosition = (a + b) / 2
        node.simdOrientation = simd_quatf(from: SIMD3<Float>(0, 1, 0), to: (b - a) / len)
        marks.addChildNode(node)
    }
}

private struct ARContainer: UIViewRepresentable {
    var session: OutsideSession
    func makeUIView(context: Context) -> ARSCNView { session.view }
    func updateUIView(_ view: ARSCNView, context: Context) {}
}

struct OutsideScreen: View {
    var name: String
    var onDone: (OutsideInput) -> Void
    @Environment(\.dismiss) private var dismiss
    @StateObject private var session = OutsideSession()
    @State private var mode = OutsideMode.corner
    @State private var asking = false
    @State private var leaving = false

    var body: some View {
        ZStack {
            ARContainer(session: session).ignoresSafeArea()
            Image(systemName: "plus")
                .font(.system(size: 34, weight: .light))
                .foregroundStyle(.white)
                .shadow(color: .black, radius: 2)
                .allowsHitTesting(false)
                .ignoresSafeArea()
            VStack(spacing: 10) {
                Text(session.message)
                    .font(.callout)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .padding(10)
                    .background(Color.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 12))
                Spacer()
                HStack {
                    TorchButton()
                    Spacer()
                    if session.points.count > 2 && !session.closed {
                        Button("Замкнуть") { asking = true }
                            .buttonStyle(.borderedProminent).tint(.green)
                    }
                    Spacer()
                    dark("Отменить") { session.undo() }
                }
                Picker("Что отмечаем", selection: $mode) {
                    ForEach(OutsideMode.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .background(Color.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 9))
                .environment(\.colorScheme, .dark)
                .disabled(session.half)
                HStack {
                    dark("Выйти") { leaving = true }
                    Spacer()
                    Button("Отметить") { session.mark(mode) }
                        .buttonStyle(.borderedProminent)
                    Spacer()
                    Button("Готово") { onDone(session.input(name: name)); dismiss() }
                        .buttonStyle(.borderedProminent)
                        .disabled(!session.closed)
                }
                .controlSize(.large)
            }
            .padding()
        }
        .onAppear { session.start() }
        .onDisappear { session.stop() }
        .confirmationDialog("Замкнуть контур", isPresented: $asking, titleVisibility: .visible) {
            Button("Я навёл на первый угол") { session.close(back: true) }
            Button("Замкнуть без проверки") { session.close(back: false) }
            Button("Продолжить обход", role: .cancel) {}
        } message: {
            Text("Вернитесь к первому углу (зелёная метка) и наведите на него: так видна ошибка обхода.")
        }
        .confirmationDialog("Выйти без сохранения?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Выйти", role: .destructive) { dismiss() }
            Button("Продолжить обмер", role: .cancel) {}
        }
    }

    private func dark(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(.borderedProminent)
            .tint(Color(white: 0.25))
            .foregroundStyle(.white)
    }
}
