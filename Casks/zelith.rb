cask "zelith" do
  version "0.7.0"
  sha256 arm:          "058b8494e2e3b4df92156d2342d51a45e47e2406d2af427128f2f141c8394b2c",
         arm64_linux:  "7b3485e430314d1de4a03e40bb381b4495839136bb8749867d00efd6c67b850c",
         x86_64_linux: "86c603c0a543582271a1cd054d6269457d39eddcb8acc372545e4db3acc51529"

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
