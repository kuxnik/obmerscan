import Foundation
import JavaScriptCore

// MARK: - Модель (те же поля, что в core.js)

struct Measure: Codable, Equatable {
    var scan: Double
    var meas: Double?
}

struct Wall: Codable, Identifiable, Equatable {
    var id: String
    var angle: Double
    var scan: Double
    var meas: Double?
    var t: Double?
    var added: Bool
    var color: String? = nil
}

enum OpeningKind: String, Codable, CaseIterable, Identifiable {
    case door, window, opening
    var id: String { rawValue }
    var title: String {
        switch self {
        case .door: return "Дверь"
        case .window: return "Окно"
        case .opening: return "Проём"
        }
    }
}

struct Opening: Codable, Identifiable, Equatable {
    var id: String
    var wall: String
    var kind: OpeningKind
    var off: Double
    var w: Double
    var h: Double
    var sill: Double
    var checked: Bool
    var hinge: String
    var swing: String
    var color: String? = nil
}

/// Место комнаты в координатах скана: комнаты с одним scan стоят относительно друг друга как в жизни.
struct RoomPosition: Codable, Equatable {
    var scan: String
    var x: Double
    var y: Double
}

/// Стыковка с комнатой из другого скана: own — своя дверь, other — та же дверь с другой стороны.
struct RoomJoin: Codable, Equatable, Hashable {
    var own: String
    var to: String
    var other: String
}

struct RoomModel: Codable, Equatable {
    var v: Int
    var name: String
    var height: Measure
    var scale: Double
    var walls: [Wall]
    var openings: [Opening]
    var extra: [[Double]]
    var notes: [String]
    // поля приложения и обмера снаружи; в файлах старых версий их нет
    var outside: Bool? = nil
    var ridge: Double? = nil
    var object: String? = nil
    var floor: Int? = nil
    var pos: RoomPosition? = nil
    var floor3d: String? = nil
    var rid: String? = nil
    var joins: [RoomJoin]? = nil

    var isOutside: Bool { outside ?? false }
}

// MARK: - Результат расчёта

struct Prim: Decodable {
    var k: String       // l — линия, a — дуга, t — текст
    var lay: String
    var w: Double
    var p: [Double]
    var s: String?
    var al: Int?
    var mw: Double?     // наибольшая ширина текста
}

struct PlanWall: Decodable, Identifiable {
    var id: String
    var n: Int
    var a: [Double]
    var b: [Double]
    var len: Double
    var t: Double
    var tKnown: Bool
    var measured: Bool
}

struct PlanOpening: Decodable, Identifiable {
    var id: String
    var mark: String
    var kind: OpeningKind
    var wallN: Int
    var off: Double
    var w: Double
    var h: Double
    var sill: Double
    var checked: Bool
}

struct Plan: Decodable {
    var walls: [PlanWall]
    var openings: [PlanOpening]
    var height: Double
    var heightMeasured: Bool
    var area: Double
    var perimeter: Double
    var volume: Double
    var wallArea: Double
    var diagonals: [Double]
    var warnings: [String]
    var prims: [Prim]
    var bounds: [Double]
    var facade: [Prim]
    var facadeBounds: [Double]
    var corners: [[Double]]
}

// MARK: - Скан для передачи в ядро (метры, оси ARKit)

struct ScanSurface: Codable, Equatable {
    var id: String
    var kind: String?
    var parent: String?
    var c: [Double]
    var a: [Double]
    var w: Double
    var h: Double
    var curved: Bool?
    var l: [Int]? = nil     // цвет слева и справа от направления стены
    var r: [Int]? = nil
}

struct ScanInput: Codable, Equatable {
    var name: String
    var walls: [ScanSurface]
    var items: [ScanSurface]
    var sections: [ScanSection]? = nil
    var floor: [[Double]]? = nil       // x, z, r, g, b
}

/// Назначение комнаты, которое определил RoomPlan (спальня, кухня…).
struct ScanSection: Codable, Equatable {
    var label: String
    var c: [Double]
}

// MARK: - Обмер снаружи и крыша

struct OutsideItem: Codable {
    var id: String
    var kind: String
    var wall: Int       // стена от угла wall к следующему
    var off: Double
    var w: Double
    var h: Double
    var sill: Double
}

struct OutsideInput: Codable {
    var name: String
    var points: [[Double]]
    var closing: [Double]?
    var items: [OutsideItem]
    var eave: Double?
    var ridge: Double?
}

enum RoofKind: String, Codable, CaseIterable, Identifiable {
    case gable, hip, shed, flat
    var id: String { rawValue }
    var title: String {
        switch self {
        case .gable: return "Двускатная"
        case .hip: return "Вальмовая"
        case .shed: return "Односкатная"
        case .flat: return "Плоская"
        }
    }
}

struct RoofModel: Codable, Equatable {
    var name: String = ""
    var kind: RoofKind = .gable
    var L: Double = 10_000
    var W: Double = 8_000
    var rise: Double = 2_500
    var over: Double = 500
    var scale: Double = 100
}

struct RoofPlan: Decodable {
    var angle: Double
    var percent: Double
    var area: Double
    var planArea: Double
    var rafter: Double
    var ridge: Double
    var hip: Double
    var warnings: [String]
    var prims: [Prim]
    var bounds: [Double]
}

struct FloorSheet: Codable {
    var name: String
    var rooms: [RoomModel]
}

struct BuildingSheet: Codable {
    var name: String
    var floors: [FloorSheet]
}

/// Объект целиком: для PDF, 3D и значка.
struct BuildingFile: Codable {
    var name: String
    var date: String = ""
    var floors: [FloorSheet] = []
    var outside: [RoomModel] = []
    var roof: RoofModel? = nil
    var mode: String = "iso"
    var pick: PdfPick? = nil
    var plain: Bool? = nil      // 3D в условных цветах

    var colored: Bool { floors.contains { $0.rooms.contains { r in r.floor3d != nil || r.walls.contains { $0.color != nil } } } }
}

/// Какие листы печатать. Общий обмерный лист этажа первый, остальное по запросу.
struct PdfPick: Codable, Equatable {
    var floor = true
    var rooms: Set<String> = []
    var walls: Set<String> = []
    var outside = false
    var facades = false
    var roof = false
}

struct FloorPlan: Decodable {
    var prims: [Prim]
    var bounds: [Double]
    var pieces: [[String]]
    var warnings: [String]
}

struct PdfPage: Decodable {
    var w: Double
    var h: Double
    var prims: [Prim]
}

struct IconPoly: Decodable {
    var c: String
    var s: Double
    var p: [Double]
}

struct Scene3D: Decodable {
    struct Group: Decodable {
        var c: String
        var v: [Float]
    }
    var size: [Double]
    var groups: [Group]
}

struct CarryInput: Codable {
    var scan: ScanInput
    var old: [RoomModel]
}

struct CoreError: LocalizedError {
    var text: String
    var errorDescription: String? { text }
}

/// Обёртка над core.js. Используется только с главного потока.
final class Core {
    static let shared = Core()
    private let context: JSContext
    private let object: JSValue
    private var lastError: String?

    private init() {
        guard let ctx = JSContext(),
              let url = Bundle.main.url(forResource: "core", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else {
            fatalError("core.js не найден")
        }
        context = ctx
        ctx.evaluateScript(source)
        object = ctx.objectForKeyedSubscript("Obmer")
        ctx.exceptionHandler = { [weak self] _, error in
            self?.lastError = error?.objectForKeyedSubscript("message")?.toString() ?? error?.toString()
        }
    }

    private func call(_ name: String, _ args: [Any]) throws -> String {
        lastError = nil
        let result = object.invokeMethod(name, withArguments: args)
        if let text = lastError { throw CoreError(text: text) }
        guard let result, result.isString, let string = result.toString() else {
            throw CoreError(text: "Ошибка расчёта")
        }
        return string
    }

    private func json<T: Encodable>(_ value: T) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(text.utf8))
    }

    /// Один скан может дать несколько комнат.
    func models(from scan: ScanInput) throws -> [RoomModel] {
        try decode([RoomModel].self, call("importJSON", [json(scan)]))
    }

    /// Комнаты заново из скана; промеры, имена и стыковки берутся из старых.
    func models(from scan: ScanInput, old: [RoomModel]) throws -> [RoomModel] {
        try decode([RoomModel].self, call("carryJSON", [json(CarryInput(scan: scan, old: old))]))
    }

    func demo() throws -> RoomModel {
        try decode(RoomModel.self, call("demoJSON", []))
    }

    func plan(_ model: RoomModel) throws -> Plan {
        try decode(Plan.self, call("viewJSON", [json(model)]))
    }

    /// DXF R12 в кодировке Windows-1251, как её ждёт ZWCAD.
    func dxf(_ model: RoomModel) throws -> Data { try cp1251(call("dxfText", [json(model)])) }
    func dxf(_ roof: RoofModel) throws -> Data { try cp1251(call("roofDxfText", [json(roof)])) }
    func dxf(_ floor: FloorSheet) throws -> Data { try cp1251(call("floorDxfText", [json(floor)])) }

    /// IFC 2x3 — чистый ASCII, кириллица закодирована внутри.
    func ifc(_ building: BuildingSheet) throws -> Data { Data(try call("ifcText", [json(building)]).utf8) }

    func floor(_ sheet: FloorSheet) throws -> FloorPlan { try decode(FloorPlan.self, call("floorJSON", [json(sheet)])) }
    func pages(_ file: BuildingFile) throws -> [PdfPage] { try decode([PdfPage].self, call("pdfJSON", [json(file)])) }
    func scene(_ file: BuildingFile) throws -> Scene3D { try decode(Scene3D.self, call("sceneJSON", [json(file)])) }
    func icon(_ file: BuildingFile) throws -> [IconPoly] { try decode([IconPoly].self, call("iconJSON", [json(file)])) }

    func outside(_ input: OutsideInput) throws -> RoomModel {
        try decode(RoomModel.self, call("outsideJSON", [json(input)]))
    }

    func roof(_ model: RoofModel) throws -> RoofPlan {
        try decode(RoofPlan.self, call("roofJSON", [json(model)]))
    }

    private func cp1251(_ text: String) throws -> Data {
        guard let data = text.data(using: .windowsCP1251, allowLossyConversion: true) else {
            throw CoreError(text: "Не удалось записать DXF")
        }
        return data
    }
}
