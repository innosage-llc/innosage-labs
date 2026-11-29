# Modify only the ignored, freshly generated candidate Xcode project.
require 'xcodeproj'
require 'fileutils'
require 'shellwords'
project_path, swift_source, node = ARGV
project = Xcodeproj::Project.open(project_path)
app = project.targets.find { |t| t.name == 'AIRecorder' }
raise 'AIRecorder application target missing' unless app
raise 'startup target already present; use a fresh candidate' if project.targets.any? { |t| t.name == 'StartupGateUITests' }
# Observe the toolchain's effective inputs after its last environment source.
bundle = app.shell_script_build_phases.find { |phase| phase.name == 'Bundle React Native code and images' }
raise 'Expo bundle phase missing' unless bundle
lines = bundle.shell_script.rstrip.lines
invoke = lines.pop
raise 'unrecognized React Native bundle invocation' unless invoke&.include?('/scripts/react-native-xcode.sh')
app_root = File.expand_path('../..', project_path)
guard = [File.realpath(node), File.join(__dir__, 'check-ios-bundle.mjs'), app_root].shelljoin
bundle.shell_script = lines.join + guard + " || exit 1\n" + invoke + "\n"
folder = File.join(File.dirname(project_path), 'StartupGateUITests')
FileUtils.mkdir_p(folder)
sources = ['StartupGateTests.swift', 'StabilityWindow.swift', 'MarkdownGateTests.swift', 'LibraryImportTests.swift']
sources.each { |name| FileUtils.cp(File.join(File.dirname(swift_source), name), File.join(folder, name)) }
# This target is generated exclusively for Release Simulator verification.
offline_fixture = 'LibraryOfflineFixture.mm'
FileUtils.cp(File.join(File.dirname(swift_source), 'import-test', offline_fixture), File.join(folder, offline_fixture))
fixture_group = project.main_group.new_group('LocalSimulatorFixture', 'StartupGateUITests')
app.add_file_references([fixture_group.new_file(offline_fixture)])
target = project.new_target(:ui_test_bundle, 'StartupGateUITests', :ios, '16.4')
target.add_dependency(app)
group = project.main_group.new_group('StartupGateUITests', 'StartupGateUITests')
target.add_file_references(sources.map { |name| group.new_file(name) })
target.build_configurations.each do |config|
  config.build_settings.merge!('TEST_TARGET_NAME' => 'AIRecorder', 'PRODUCT_NAME' => '$(TARGET_NAME)', 'PRODUCT_BUNDLE_IDENTIFIER' => 'co.innosage.labs.startupgate.tests', 'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0', 'CODE_SIGNING_ALLOWED' => 'NO')
end
project.save
scheme_path = File.join(project_path, 'xcshareddata', 'xcschemes', 'AIRecorder.xcscheme')
scheme = Xcodeproj::XCScheme.new(scheme_path)
scheme.add_test_target(target)
scheme.save_as(project_path, 'AIRecorder', true)
