import SwiftUI

/// Рисует те же примитивы, что уходят в DXF. Всегда чёрным по белому, как на листе.
struct PlanCanvas: View {
    var prims: [Prim]
    var bounds: [Double]
    var walls: [PlanWall] = []
    var selected: String? = nil
    var onTap: (String) -> Void = { _ in }
    @State private var zoom: CGFloat = 1
    @State private var baseZoom: CGFloat = 1
    @State private var shift: CGSize = .zero
    @State private var baseShift: CGSize = .zero

    private struct Fit {
        var k: CGFloat
        var origin: CGPoint
        func point(_ x: Double, _ y: Double) -> CGPoint {
            CGPoint(x: origin.x + CGFloat(x) * k, y: origin.y - CGFloat(y) * k)
        }
    }

    private func fit(_ size: CGSize) -> Fit {
        let b = bounds.map { CGFloat($0) }
        let w = max(b[2] - b[0], 1), h = max(b[3] - b[1], 1)
        let k = min((size.width - 16) / w, (size.height - 16) / h) * zoom
        return Fit(k: k, origin: CGPoint(
            x: size.width / 2 + shift.width - (b[0] + b[2]) / 2 * k,
            y: size.height / 2 + shift.height + (b[1] + b[3]) / 2 * k))
    }

    var body: some View {
        GeometryReader { geo in
            Canvas { ctx, size in
                let f = fit(size)
                if let id = selected, let w = walls.first(where: { $0.id == id }) {
                    var path = Path()
                    path.move(to: f.point(w.a[0], w.a[1]))
                    path.addLine(to: f.point(w.b[0], w.b[1]))
                    ctx.stroke(path, with: .color(.orange.opacity(0.6)), style: StrokeStyle(lineWidth: 10, lineCap: .round))
                }
                for e in prims { draw(e, ctx, f) }
            }
            .background(Color.white)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 8)
                .onChanged { g in
                    shift = CGSize(width: baseShift.width + g.translation.width, height: baseShift.height + g.translation.height)
                }
                .onEnded { _ in baseShift = shift })
            .simultaneousGesture(MagnificationGesture()
                .onChanged { zoom = min(max(baseZoom * $0, 1), 20) }
                .onEnded { _ in
                    baseZoom = zoom
                    if zoom == 1 { shift = .zero; baseShift = .zero }
                })
            .simultaneousGesture(SpatialTapGesture().onEnded { g in tap(g.location, geo.size) })
        }
        .clipped()
        .accessibilityLabel("План помещения")
    }

    private func color(_ layer: String) -> Color {
        switch layer {
        case "OBMER-DIM": return Color(red: 0.0, green: 0.35, blue: 0.65)
        case "OBMER-NUM": return Color(red: 0.75, green: 0.1, blue: 0.1)
        case "OBMER-HID": return .gray
        case "OBMER-EXTRA": return .purple
        default: return .black
        }
    }

    private func draw(_ e: Prim, _ ctx: GraphicsContext, _ f: Fit) {
        let p = e.p, c = color(e.lay)
        switch e.k {
        case "l":
            var path = Path()
            path.move(to: f.point(p[0], p[1]))
            path.addLine(to: f.point(p[2], p[3]))
            let style = StrokeStyle(lineWidth: max(CGFloat(e.w) * f.k, 0.7), lineCap: .round,
                                    dash: e.lay == "OBMER-HID" ? [4, 2] : [])
            ctx.stroke(path, with: .color(c), style: style)
        case "a":
            var path = Path()
            // ось Y экрана направлена вниз, поэтому углы меняют знак
            var sweep = (p[4] - p[3]).truncatingRemainder(dividingBy: 360)
            if sweep <= 0 { sweep += 360 }
            let steps = 32
            for i in 0...steps {
                let a = (p[3] + sweep * Double(i) / Double(steps)) * .pi / 180
                let q = f.point(p[0] + p[2] * cos(a), p[1] + p[2] * sin(a))
                if i == 0 { path.move(to: q) } else { path.addLine(to: q) }
            }
            ctx.stroke(path, with: .color(c), lineWidth: 0.7)
        default:
            let size = CGFloat(p[2]) * f.k / 0.72      // высота прописных -> кегль
            guard size > 3, let s = e.s else { return }
            var t = ctx
            t.translateBy(x: f.point(p[0], p[1]).x, y: f.point(p[0], p[1]).y)
            t.rotate(by: .degrees(-p[3]))
            let text = t.resolve(Text(s).font(.system(size: size)).foregroundColor(c))
            let box = text.measure(in: CGSize(width: 10_000, height: 10_000))
            let base = text.firstBaseline(in: box)
            t.draw(text, in: CGRect(x: e.al == 1 ? -box.width / 2 : 0, y: -base, width: box.width, height: box.height))
        }
    }

    private func tap(_ at: CGPoint, _ size: CGSize) {
        let f = fit(size)
        var best: (id: String, d: CGFloat)?
        for w in walls {
            let a = f.point(w.a[0], w.a[1]), b = f.point(w.b[0], w.b[1])
            let dx = b.x - a.x, dy = b.y - a.y, l = max(dx * dx + dy * dy, 0.001)
            let t = min(max(((at.x - a.x) * dx + (at.y - a.y) * dy) / l, 0), 1)
            let d = hypot(at.x - a.x - t * dx, at.y - a.y - t * dy)
            if d < (best?.d ?? 32) { best = (w.id, d) }
        }
        if let best { onTap(best.id) }
    }
}
