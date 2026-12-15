# Serves what the configured install and build commands wrote.
run lambda { |_env|
  [200, { "content-type" => "text/plain" }, [File.read("installed.txt"), File.read("built.txt")]]
}
