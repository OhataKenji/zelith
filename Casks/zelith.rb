cask "zelith" do
  version "0.5.0"
  sha256 arm:          "36e0add0473eed0de299899014e0adf6ab6fa219115c08e3661732373099558d",
         arm64_linux:  "240ed736a955a954f2aa29d55a6c4ed77f799b7b939a92cad95c1a31a3d4aa4f",
         x86_64_linux: "0a4fb47f76fd628572aa8307fb1505a568f79a596e7ed6bd8bbb925d4f61e6d8"

  on_macos do
    url "https://github.com/OhataKenji/zelith/releases/download/v#{version}/Zelith_#{version}_aarch64.dmg"

    depends_on arch: :arm64

    app "Zelith.app"
  end
  on_linux do
    arch arm: "aarch64", intel: "amd64"

    url "https://github.com/OhataKenji/zelith/releases/download/v#{version}/Zelith_#{version}_#{arch}.AppImage"

    app_image "Zelith_#{version}_#{arch}.AppImage", target: "Zelith.AppImage"
  end

  name "Zelith"
  desc "GUI client for Bazel"
  homepage "https://github.com/OhataKenji/zelith/"

  caveats <<~EOS
    Zelith requires Bazelisk or Bazel on your PATH.
  EOS
end
