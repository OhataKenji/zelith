cask "zelith" do
  version "0.6.1"
  sha256 arm:          "25d4598307e5fbe62ded01c2cdd72cf4d7b8cd141440a51f3a83bcec45f59345",
         arm64_linux:  "022d6333798ed42c6cbede703c7748333b3add5306d58279cacc77904780a89b",
         x86_64_linux: "92f9420688255ebb8c580472fad11b95b0d9fcaaf5501bc0a37f0d7410b651f1"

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
