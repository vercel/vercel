package main

import (
	"container/list"
	"context"
	"hash/fnv"
	"os"
	"path"
	"sync"
	"syscall"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"
)

const (
	blockSize = 1 << 20
	maxBlocks = 256
)

type mount struct {
	client   *client
	blocks   blockCache
	listings sync.Map // path -> *listing
}

// shared runs one fetch for every caller that waits on it. The fetch is not
// tied to any caller, so a caller that gives up gets EINTR and the others
// still get the answer.
type shared struct {
	start sync.Once
	done  chan struct{}
}

func newShared() shared { return shared{done: make(chan struct{})} }

func (s *shared) wait(ctx context.Context, fetch func(context.Context)) syscall.Errno {
	s.start.Do(func() {
		go func() {
			defer close(s.done)
			fetch(context.Background())
		}()
	})
	select {
	case <-s.done:
		return 0
	case <-ctx.Done():
		return syscall.EINTR
	}
}

type listing struct {
	shared
	entries map[string]entry
	order   []string
	errno   syscall.Errno
}

// list lists a directory once for the life of the mount, so a directory node
// that the kernel forgets and looks up again doesn't list it again.
func (m *mount) list(ctx context.Context, p string) (*listing, syscall.Errno) {
	v, _ := m.listings.LoadOrStore(p, &listing{shared: newShared()})
	l := v.(*listing)
	if errno := l.wait(ctx, func(ctx context.Context) {
		r, errno := m.client.call(ctx, request{Op: "list", Path: p})
		if errno != 0 {
			l.errno = errno
			m.listings.CompareAndDelete(p, l)
			return
		}
		l.entries = make(map[string]entry, len(r.Entries))
		for _, e := range r.Entries {
			l.entries[e.Name] = e
			l.order = append(l.order, e.Name)
		}
	}); errno != 0 {
		return nil, errno
	}
	return l, l.errno
}

type blockKey struct {
	path  string
	index int64
}

type block struct {
	shared
	key   blockKey
	data  []byte
	errno syscall.Errno
}

// blockCache keeps the most recently read blocks, up to maxBlocks of them.
// Readers of a block that is still loading wait for that one read.
type blockCache struct {
	mu     sync.Mutex
	blocks map[blockKey]*list.Element
	recent list.List
}

func (c *blockCache) get(key blockKey) *block {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocks == nil {
		c.blocks = map[blockKey]*list.Element{}
	}
	if el, ok := c.blocks[key]; ok {
		c.recent.MoveToFront(el)
		return el.Value.(*block)
	}
	b := &block{shared: newShared(), key: key}
	c.blocks[key] = c.recent.PushFront(b)
	for c.recent.Len() > maxBlocks {
		oldest := c.recent.Back()
		c.recent.Remove(oldest)
		delete(c.blocks, oldest.Value.(*block).key)
	}
	return b
}

func (c *blockCache) drop(b *block) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.blocks[b.key]; ok && el.Value == b {
		c.recent.Remove(el)
		delete(c.blocks, b.key)
	}
}

// readBlock reads one block of a file of the given size once and keeps it
// while it is among the recently read blocks, since a snapshot never changes.
func (m *mount) readBlock(ctx context.Context, p string, index, size int64) ([]byte, syscall.Errno) {
	b := m.blocks.get(blockKey{p, index})
	if errno := b.wait(ctx, func(ctx context.Context) {
		r, errno := m.client.call(ctx, request{Op: "read", Path: p, Offset: index * blockSize, Length: blockSize})
		b.data, b.errno = r.Data, errno
		if errno == 0 && int64(len(r.Data)) < min(blockSize, size-index*blockSize) {
			b.errno = syscall.EIO
		}
		if b.errno != 0 {
			m.blocks.drop(b)
		}
	}); errno != 0 {
		return nil, errno
	}
	return b.data, b.errno
}

type dirNode struct {
	fs.Inode
	m    *mount
	path string
	e    entry
}

var (
	_ fs.NodeLookuper  = (*dirNode)(nil)
	_ fs.NodeReaddirer = (*dirNode)(nil)
	_ fs.NodeGetattrer = (*dirNode)(nil)
)

func newRoot(c *client) *dirNode {
	return &dirNode{m: &mount{client: c}, path: "/"}
}

func (d *dirNode) Getattr(_ context.Context, _ fs.FileHandle, out *fuse.AttrOut) syscall.Errno {
	setAttr(&out.Attr, entry{Type: "dir", Mtime: d.e.Mtime})
	return 0
}

func (d *dirNode) Lookup(ctx context.Context, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	l, errno := d.m.list(ctx, d.path)
	if errno != 0 {
		return nil, errno
	}
	e, ok := l.entries[name]
	if !ok {
		return nil, syscall.ENOENT
	}
	child := path.Join(d.path, name)
	setAttr(&out.Attr, e)
	switch e.Type {
	case "dir":
		return d.NewInode(ctx, &dirNode{m: d.m, path: child, e: e}, stableAttr(child, fuse.S_IFDIR)), 0
	case "symlink":
		return d.NewInode(ctx, &symlinkNode{target: e.LinkTarget, e: e}, stableAttr(child, fuse.S_IFLNK)), 0
	default:
		return d.NewInode(ctx, &fileNode{m: d.m, path: child, e: e}, stableAttr(child, fuse.S_IFREG)), 0
	}
}

func (d *dirNode) Readdir(ctx context.Context) (fs.DirStream, syscall.Errno) {
	l, errno := d.m.list(ctx, d.path)
	if errno != 0 {
		return nil, errno
	}
	list := make([]fuse.DirEntry, 0, len(l.order))
	for _, name := range l.order {
		list = append(list, fuse.DirEntry{Name: name, Mode: fileType(l.entries[name].Type)})
	}
	return fs.NewListDirStream(list), 0
}

type fileNode struct {
	fs.Inode
	m    *mount
	path string
	e    entry
}

var (
	_ fs.NodeGetattrer = (*fileNode)(nil)
	_ fs.NodeOpener    = (*fileNode)(nil)
	_ fs.NodeReader    = (*fileNode)(nil)
)

func (f *fileNode) Getattr(_ context.Context, _ fs.FileHandle, out *fuse.AttrOut) syscall.Errno {
	setAttr(&out.Attr, f.e)
	return 0
}

func (f *fileNode) Open(_ context.Context, flags uint32) (fs.FileHandle, uint32, syscall.Errno) {
	if flags&(syscall.O_WRONLY|syscall.O_RDWR) != 0 {
		return nil, 0, syscall.EROFS
	}
	return nil, fuse.FOPEN_KEEP_CACHE, 0
}

func (f *fileNode) Read(ctx context.Context, _ fs.FileHandle, dest []byte, off int64) (fuse.ReadResult, syscall.Errno) {
	end := min(off+int64(len(dest)), f.e.Size)
	out := dest[:0]
	for pos := off; pos < end; {
		index := pos / blockSize
		data, errno := f.m.readBlock(ctx, f.path, index, f.e.Size)
		if errno != 0 {
			return nil, errno
		}
		start := pos - index*blockSize
		if start >= int64(len(data)) {
			break
		}
		n := min(int64(len(data))-start, end-pos)
		out = append(out, data[start:start+n]...)
		pos += n
	}
	return fuse.ReadResultData(out), 0
}

type symlinkNode struct {
	fs.Inode
	target string
	e      entry
}

var (
	_ fs.NodeReadlinker = (*symlinkNode)(nil)
	_ fs.NodeGetattrer  = (*symlinkNode)(nil)
)

func (s *symlinkNode) Readlink(context.Context) ([]byte, syscall.Errno) {
	return []byte(s.target), 0
}

func (s *symlinkNode) Getattr(_ context.Context, _ fs.FileHandle, out *fuse.AttrOut) syscall.Errno {
	setAttr(&out.Attr, s.e)
	return 0
}

// stableAttr numbers each path the same way every time it is looked up, so
// tools that compare inode numbers see a file the kernel forgot and looked up
// again as the same file.
func stableAttr(p string, mode uint32) fs.StableAttr {
	h := fnv.New64a()
	h.Write([]byte(p))
	ino := h.Sum64()
	if ino <= 1 {
		ino += 2
	}
	return fs.StableAttr{Mode: mode, Ino: ino}
}

// setAttr shows each entry as owned by the user who mounted the drive, with
// the snapshot's read and execute bits plus owner read, since only that user
// can open the mount.
func setAttr(a *fuse.Attr, e entry) {
	perm := e.Mode&0o555 | 0o400
	a.Mode = fileType(e.Type) | perm
	a.Uid, a.Gid = uint32(os.Getuid()), uint32(os.Getgid())
	if e.Type == "dir" {
		a.Mode = fuse.S_IFDIR | 0o555
	}
	a.Size = uint64(e.Size)
	if e.Type == "symlink" {
		a.Size = uint64(len(e.LinkTarget))
	}
	sec := uint64(e.Mtime / 1000)
	nsec := uint32((e.Mtime % 1000) * 1_000_000)
	a.Mtime, a.Mtimensec = sec, nsec
	a.Ctime, a.Ctimensec = sec, nsec
	a.Atime, a.Atimensec = sec, nsec
	a.Nlink = 1
	a.Blocks = (a.Size + 511) / 512
}

func fileType(t string) uint32 {
	switch t {
	case "dir":
		return fuse.S_IFDIR
	case "symlink":
		return fuse.S_IFLNK
	default:
		return fuse.S_IFREG
	}
}
