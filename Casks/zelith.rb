cask "zelith" do
  version "0.6.0"
  sha256 arm:          "b6c9729a632152a92b8928ebc5655fdd57f395b44d745230ca8e975226ba81fd",
         arm64_linux:  "057cb31abbe840365e4081fa3895742e82aa6015351e150e70a2122f25ad7298",
         x86_64_linux: "54c9b3324fef8b05856fdcdbf3bf6e5ee5d849e866adb644dc850b7fac249e2f"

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
