import SceneKit
import SwiftUI

private func paint(_ name: String) -> UIColor {
    if let at = name.firstIndex(of: "#"), let v = UInt32(name[name.index(after: at)...], radix: 16) {
        return UIColor(red: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }
    switch name {
    case "cap": return UIColor(red: 0.98, green: 0.96, blue: 0.93, alpha: 1)
    case "floor": return UIColor(red: 0.36, green: 0.55, blue: 0.69, alpha: 1)
    case "door": return UIColor(red: 0.84, green: 0.55, blue: 0.24, alpha: 1)
    case "window": return UIColor(red: 0.47, green: 0.78, blue: 0.94, alpha: 1)
    case "roof": return UIColor(red: 0.75, green: 0.33, blue: 0.26, alpha: 1)
    default: return UIColor(red: 0.84, green: 0.80, blue: 0.75, alpha: 1)
    }
}

private let tile = Color(red: 0.15, green: 0.22, blue: 0.29)

/// Планчик комнаты или макет объекта по его настоящим размерам.
struct PlanIcon: View {
    var polys: [IconPoly]?
    var size: CGFloat

    var body: some View {
        Group {
            if let polys, !polys.isEmpty {
                Canvas { ctx, box in
                    let pad = box.width * 0.08, k = box.width - pad * 2
                    for q in polys {
                        var path = Path()
                        for i in stride(from: 0, to: q.p.count - 1, by: 2) {
                            let pt = CGPoint(x: pad + CGFloat(q.p[i]) * k, y: pad + CGFloat(q.p[i + 1]) * k)
                            if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
                        }
                        path.closeSubpath()
                        let fill = GraphicsContext.Shading.color(shade(q))
                        ctx.fill(path, with: fill)
                        ctx.stroke(path, with: fill, lineWidth: 0.4)
                    }
                }
            } else {
                Image(systemName: "square.dashed").foregroundStyle(.white.opacity(0.5))
            }
        }
        .frame(width: size, height: size)
        .background(tile, in: RoundedRectangle(cornerRadius: size * 0.18))
        .accessibilityHidden(true)
    }

    private func shade(_ q: IconPoly) -> Color {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        paint(q.c).getRed(&r, green: &g, blue: &b, alpha: &a)
        return Color(red: Double(r) * q.s, green: Double(g) * q.s, blue: Double(b) * q.s)
    }
}

/// Модель можно вращать, приближать и сдвигать пальцами.
struct SceneBox: UIViewRepresentable {
    var scene: Scene3D

    func makeUIView(context: Context) -> SCNView {
        let view = SCNView()
        view.scene = SCNScene()
        view.backgroundColor = UIColor(tile)
        view.antialiasingMode = .multisampling4X
        view.allowsCameraControl = true
        view.defaultCameraController.interactionMode = .orbitTurntable
        light(view.scene!.rootNode)
        fill(view)
        aim(view)
        return view
    }

    func updateUIView(_ view: SCNView, context: Context) { fill(view) }

    private func light(_ root: SCNNode) {
        let ambient = SCNNode()
        ambient.light = SCNLight()
        ambient.light?.type = .ambient
        ambient.light?.intensity = 780
        root.addChildNode(ambient)
        let sun = SCNNode()
        sun.light = SCNLight()
        sun.light?.type = .directional
        sun.light?.intensity = 380
        sun.eulerAngles = SCNVector3(-1.0, 0.6, 0)
        root.addChildNode(sun)
    }

    private func aim(_ view: SCNView) {
        let size = scene.size.map { Float($0) }
        let span = max(size[0], size[2], size[1], 1)
        let center = SCNVector3(0, size[1] / 2, 0)
        let camera = SCNNode()
        camera.camera = SCNCamera()
        camera.camera?.zNear = 0.05
        camera.camera?.zFar = Double(span) * 20 + 50
        camera.position = SCNVector3(span * 0.7, span * 1.5, span * 1.2)
        view.scene?.rootNode.addChildNode(camera)
        camera.look(at: center)
        view.pointOfView = camera
        view.defaultCameraController.target = center
    }

    private func fill(_ view: SCNView) {
        guard let root = view.scene?.rootNode else { return }
        root.childNode(withName: "model", recursively: false)?.removeFromParentNode()
        let model = SCNNode()
        model.name = "model"
        for group in scene.groups {
            var points: [SCNVector3] = [], normals: [SCNVector3] = []
            for i in stride(from: 0, to: group.v.count - 8, by: 9) {
                let t = (0..<3).map { SIMD3<Float>(group.v[i + $0 * 3], group.v[i + $0 * 3 + 1], group.v[i + $0 * 3 + 2]) }
                let n = simd_cross(t[1] - t[0], t[2] - t[0]), l = simd_length(n)
                let unit = l > 0 ? n / l : SIMD3<Float>(0, 1, 0)
                for p in t {
                    points.append(SCNVector3(p.x, p.y, p.z))
                    normals.append(SCNVector3(unit.x, unit.y, unit.z))
                }
            }
            let geometry = SCNGeometry(
                sources: [SCNGeometrySource(vertices: points), SCNGeometrySource(normals: normals)],
                elements: [SCNGeometryElement(indices: (0..<Int32(points.count)).map { $0 }, primitiveType: .triangles)])
            let material = SCNMaterial()
            material.diffuse.contents = paint(group.c)
            material.lightingModel = .lambert
            material.isDoubleSided = true
            if group.c.hasPrefix("window") { material.transparency = 0.6 }
            geometry.materials = [material]
            model.addChildNode(SCNNode(geometry: geometry))
        }
        root.addChildNode(model)
    }
}

struct SceneScreen: View {
    var file: BuildingFile
    @Environment(\.dismiss) private var dismiss
    @State private var outside = false
    @State private var roof = true
    @State private var plain = false

    private var both: Bool { !file.floors.isEmpty && !file.outside.isEmpty }
    private var showsOutside: Bool { file.floors.isEmpty || (both && outside) }

    private var shown: BuildingFile {
        var f = file
        if showsOutside { f.floors = [] } else { f.outside = [] }
        if !roof { f.roof = nil }
        f.plain = plain
        return f
    }

    var body: some View {
        NavigationStack {
            Group {
                if let scene = try? Core.shared.scene(shown) {
                    SceneBox(scene: scene).id("\(showsOutside)").ignoresSafeArea(edges: .bottom)
                } else {
                    ContentUnavailableView("Модель не построилась", systemImage: "cube", description: Text("Проверьте размеры стен и крыши."))
                }
            }
            .navigationTitle(file.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Закрыть") { dismiss() } }
                if both {
                    ToolbarItem(placement: .principal) {
                        Picker("Вид", selection: $outside) {
                            Text("Внутри").tag(false)
                            Text("Снаружи").tag(true)
                        }
                        .pickerStyle(.segmented)
                    }
                }
                if !showsOutside && file.colored {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(plain ? "Цвета со скана" : "Обычные цвета", systemImage: plain ? "paintpalette" : "paintpalette.fill") { plain.toggle() }
                    }
                }
                if showsOutside && file.roof != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(roof ? "Снять крышу" : "Крыша") { roof.toggle() }
                    }
                }
            }
        }
    }
}
