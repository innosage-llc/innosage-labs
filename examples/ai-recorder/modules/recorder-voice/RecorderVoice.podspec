Pod::Spec.new do |s|
  s.name = 'RecorderVoice'
  s.version = '1.0.0'
  s.summary = 'Device-local Recorder speaker profiles'
  s.homepage = 'https://github.com/innosage-llc/innosage-labs'
  s.license = 'Proprietary'
  s.author = 'InnoSage'
  s.source = { :git => 'https://github.com/innosage-llc/innosage-labs.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'apple/*.swift'
  if ENV['EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES'] == '1'
    raise 'Set RECORDER_IOS_VOICE_ENVIRONMENT' unless %w[staging production].include?(ENV['RECORDER_IOS_VOICE_ENVIRONMENT'])
    raise 'Run scripts/prepare-ios-voice.sh before pod install' unless File.exist?(File.join(__dir__,'vendor/campplus.onnx'))
    s.vendored_frameworks = 'vendor/SherpaOnnxC.xcframework', 'vendor/onnxruntime.xcframework'
    s.resources = ['vendor/campplus.onnx','android/src/device/assets/*.txt']
    s.libraries = 'c++'
    s.frameworks = 'Accelerate', 'AVFoundation', 'Security'
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) RECORDER_CAMPLUS' }
  end
end
