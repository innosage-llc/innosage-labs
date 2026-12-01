Pod::Spec.new do |s|
  s.name = 'RecorderNavigation'
  s.version = '1.0.0'
  s.summary = 'Recorder native tab bar'
  s.homepage = 'https://github.com/innosage-llc/innosage-labs'
  s.license = 'Proprietary'
  s.author = 'InnoSage'
  s.source = { :git => 'https://github.com/innosage-llc/innosage-labs.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'apple/*.swift'
end
