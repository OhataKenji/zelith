cask "zelith" do
  version "0.4.0"
  sha256 "226570909942b981f3ce260094a3804480ac8e29eb3cdb2800bb6c3b79506116"

  url "https://github.com/OhataKenji/zelith/releases/download/v#{version}/Zelith_#{version}_aarch64.dmg"
  name "Zelith"
  desc "GUI client for Bazel"
  homepage "https://github.com/OhataKenji/zelith/"

  depends_on arch: :arm64

  app "Zelith.app"

  caveats <<~EOS
    Zelith requires Bazelisk or Bazel on your PATH.
  EOS
end
