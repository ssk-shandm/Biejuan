import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO

struct PreviewError: LocalizedError {
    let errorDescription: String?

    init(_ message: String) { errorDescription = message }
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

// Use the launched app's AX tree rather than desktop-wide clicks or guessed coordinates.
func button(in app: AXUIElement, matches: (String) -> Bool) -> AXUIElement? {
    var pending = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    var visited = 0
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    while let element = pending.popLast(), visited < 2500, ProcessInfo.processInfo.systemUptime < deadline {
        visited += 1
        if attribute(element, kAXRoleAttribute) as? String == kAXButtonRole {
            for field in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] {
                if let label = attribute(element, field) as? String, matches(label.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    return element
                }
            }
        }
        if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
            pending.append(contentsOf: children)
        }
    }
    return nil
}

func waitForButton(in app: AXUIElement, name: String, matches: (String) -> Bool) throws -> AXUIElement {
    let deadline = ProcessInfo.processInfo.systemUptime + 12
    repeat {
        if let element = button(in: app, matches: matches) { return element }
        Thread.sleep(forTimeInterval: 0.25)
    } while ProcessInfo.processInfo.systemUptime < deadline
    throw PreviewError("未看到「\(name)」控件，无法确认页面已渲染")
}

func captureWindow(of pid: pid_t, to file: URL) throws {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
    var selected: (id: UInt32, area: Int) = (0, 0)
    for window in windows {
        guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
              (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let id = (window[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
              let bounds = window[kCGWindowBounds as String] as? [String: NSNumber],
              let width = bounds["Width"]?.intValue, width >= 300,
              let height = bounds["Height"]?.intValue, height >= 200 else { continue }
        if width * height > selected.area { selected = (id, width * height) }
    }
    guard selected.id != 0 else { throw PreviewError("未找到该进程的可见应用窗口") }

    let pending = file.deletingPathExtension().appendingPathExtension("pending.png")
    try? FileManager.default.removeItem(at: pending)
    defer { try? FileManager.default.removeItem(at: pending) }
    let capture = Process()
    capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-o", "-t", "png", "-l", String(selected.id), pending.path]
    try capture.run()
    let deadline = ProcessInfo.processInfo.systemUptime + 6
    while capture.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
        Thread.sleep(forTimeInterval: 0.1)
    }
    if capture.isRunning {
        capture.terminate()
        throw PreviewError("窗口截图超时")
    }
    guard capture.terminationStatus == 0,
          let source = CGImageSourceCreateWithURL(pending as CFURL, nil),
          CGImageSourceCreateImageAtIndex(source, 0, nil) != nil else {
        throw PreviewError("无法读取窗口截图，可能没有屏幕录制权限")
    }
    try FileManager.default.moveItem(at: pending, to: file)
}

func takePreviews(pid: pid_t, directory: URL) throws {
    guard AXIsProcessTrusted() else { throw PreviewError("当前进程没有辅助功能权限") }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    NSRunningApplication(processIdentifier: pid)?.activate(options: [])

    if let skip = button(in: app, matches: { $0 == "跳过指引" || $0 == "退出指引" }) {
        guard AXUIElementPerformAction(skip, kAXPressAction as CFString) == .success else {
            throw PreviewError("无法关闭新手指引")
        }
    }
    let settings = try waitForButton(in: app, name: "设置", matches: { $0 == "设置" || $0.hasSuffix(" 设置") })
    _ = try waitForButton(in: app, name: "考试模式", matches: { $0 == "考试模式" })
    try captureWindow(of: pid, to: directory.appendingPathComponent("home.png"))

    guard AXUIElementPerformAction(settings, kAXPressAction as CFString) == .success else {
        throw PreviewError("无法打开设置")
    }
    let converter = try waitForButton(in: app, name: "文档转换", matches: { $0.hasPrefix("文档转换") })
    guard AXUIElementPerformAction(converter, kAXPressAction as CFString) == .success else {
        throw PreviewError("无法打开文档转换")
    }
    _ = try waitForButton(in: app, name: "开始转换为题库 JSON", matches: { $0 == "开始转换为题库 JSON" })
    Thread.sleep(forTimeInterval: 0.3)
    try captureWindow(of: pid, to: directory.appendingPathComponent("document-conversion.png"))
}

let arguments = CommandLine.arguments
if arguments.count != 3 || pid_t(arguments[1]) == nil {
    print("用法：swift capture-macos-gui.swift <应用 PID> <截图目录>")
    exit(2)
}

do {
    try takePreviews(pid: pid_t(arguments[1]) ?? 0, directory: URL(fileURLWithPath: arguments[2], isDirectory: true))
} catch {
    print(error.localizedDescription)
    exit(1)
}
