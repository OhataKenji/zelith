cask "zelith" do
  version "0.4.0"
  sha256 arm:          "226570909942b981f3ce260094a3804480ac8e29eb3cdb2800bb6c3b79506116",
         arm64_linux:  "076ca0a40b8a1683683e1f1f2e5599c0a33b56285c8b65d29b2519144c9cc9f1",
         x86_64_linux: "1d575a3988373f9ec59567d9b636438eb01544bf369ca71da7250c5e91a6e79e"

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
