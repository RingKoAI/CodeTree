package order

import "plugin"

// LoadPlugin loads a Go plugin at runtime.
func LoadPlugin() {
	plugin.Open("plugin.so")
}
