import ExpoModulesCore
import UIKit

struct RecorderTab: Record {
  @Field var id = ""
  @Field var label = ""
  @Field var icon = ""
}

// UITabBarItem lets the visible title and VoiceOver name be set independently.
final class RecorderTabBar: ExpoView, UITabBarDelegate {
  private let bar = UITabBar()
  let onSelect = EventDispatcher()
  var selected = "record" { didSet { selectCurrent() } }
  var enabled = true { didSet { bar.items?.forEach { $0.isEnabled = enabled } } }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    bar.delegate = self
    bar.itemPositioning = .fill
    addSubview(bar)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = bounds
  }

  func configure(_ tabs: [RecorderTab]) {
    bar.items = tabs.map { tab in
      let item = UITabBarItem(title: nil, image: UIImage(named: "RecorderGlyph-" + tab.icon), tag: 0)
      item.accessibilityIdentifier = tab.id
      item.accessibilityLabel = tab.label
      item.isEnabled = enabled
      return item
    }
    selectCurrent()
  }

  private func selectCurrent() {
    bar.selectedItem = bar.items?.first { $0.accessibilityIdentifier == selected }
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard enabled, let id = item.accessibilityIdentifier else { selectCurrent(); return }
    onSelect(["id": id])
  }
}

public final class RecorderNavigationModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RecorderNavigation")
    View(RecorderTabBar.self) {
      Events("onSelect")
      Prop("tabs") { (view, tabs: [RecorderTab]) in view.configure(tabs) }
      Prop("selected") { (view, selected: String) in view.selected = selected }
      Prop("enabled") { (view, enabled: Bool) in view.enabled = enabled }
      Prop("activeColor") { (view, color: UIColor) in view.tintColor = color }
    }
  }
}
