Pod::Spec.new do |s|
  s.name = 'RecorderInterview'
  s.version = '1.0.0'
  s.summary = 'Recorder on-device interview capture'
  s.homepage = 'https://github.com/innosage-llc/innosage-labs'
  s.license = 'Proprietary'
  s.author = 'InnoSage'
  s.source = { :git => 'https://github.com/innosage-llc/innosage-labs.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  if ENV['RECORDER_IOS_INTERNAL_TESTFLIGHT'] == '1'
    s.frameworks = 'AVFoundation', 'AVKit', 'UIKit', 'CoreMedia', 'CoreVideo'
    s.source_files = 'apple/*.swift'
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) RECORDER_INTERNAL_CAMERA' }
  else
    s.source_files = 'apple/RecorderInterviewModule.swift'
  end
end
