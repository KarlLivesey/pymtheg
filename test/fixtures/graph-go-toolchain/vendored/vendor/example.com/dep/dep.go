// Package dep, vendored.
package dep

type Client struct{}

func New() *Client { return &Client{} }

func (*Client) Do() string { return "done" }

// Count has a type error in its body only: its declaration still stands.
func Count() int { return "three" }
