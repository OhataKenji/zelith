cask "zelith" do
  version "0.9.0"
  sha256 arm:          "c770924585927a138d4b985b7c81887b666ccc87e279791757f882c41d41da61",
         arm64_linux:  "ef4c978f22ab20a1885ae180a746874e50155d86693f8b0ef69ca055559b387c",
         x86_64_linux: "e884c0ae379b5ef72f2b2114d4eaae64e09a000713476534bf0f33c5e2fa48a8"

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
