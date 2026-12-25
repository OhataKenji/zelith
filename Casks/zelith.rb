cask "zelith" do
  version "0.8.0"
  sha256 arm:          "22a535015a6e1541596283196b7f3e503785c919481fc51cd8cbeb390c6d30b9",
         arm64_linux:  "60e4ec77b25b13d09dda175668e1d05cb067813067a779e7e445dfcf38640c77",
         x86_64_linux: "af3bfa2d5cbf17fe48ec3cd1b3a4ca341c32b04ddaa6ac49b0deb5523715fb89"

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
