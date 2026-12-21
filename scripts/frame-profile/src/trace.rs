//! Perfetto wire subset: TrackEvent slices and interned PerfSample stacks.
//! Chrome retains its own producer sequences, clocks and flow links.
use anyhow::Result;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{BufWriter, Write},
    path::Path,
};

/// Length-delimited protobuf builder for the fields defined in trace_packet.proto.
#[derive(Default)]
struct Packet(Vec<u8>);
impl Packet {
    fn var(&mut self, mut n: u64) {
        while n >= 128 {
            self.0.push(n as u8 | 128);
            n >>= 7
        }
        self.0.push(n as u8)
    }
    fn uint(&mut self, key: u64, n: u64) {
        self.var(key << 3);
        self.var(n)
    }
    fn bytes(&mut self, key: u64, b: &[u8]) {
        self.var(key << 3 | 2);
        self.var(b.len() as u64);
        self.0.extend_from_slice(b)
    }
    fn msg(&mut self, key: u64, fill: impl FnOnce(&mut Self)) {
        let mut sub = Self::default();
        fill(&mut sub);
        self.bytes(key, &sub.0)
    }
}

#[derive(Default)]
pub struct Timeline {
    pub spans: BTreeMap<String, Vec<(i64, i64, String)>>,
    /// Stack order is root to leaf. Times are in QPC microseconds.
    pub samples: Vec<(i64, u32, u32, Vec<String>)>,
}
impl Timeline {
    pub fn span(&mut self, track: &str, start: i64, end: i64, label: impl Into<String>) {
        if end >= start {
            self.spans
                .entry(track.to_owned())
                .or_default()
                .push((start, end, label.into()));
        }
    }
    pub fn write(mut self, dir: &Path, start: i64, native: bool) -> Result<()> {
        let path = dir.join("profile.perfetto-trace");
        if !native {
            fs::copy(dir.join("webview.pftrace"), &path)?;
        } else {
            File::create(&path)?;
        }
        let mut sink = BufWriter::new(File::options().append(true).open(path)?);
        let mut packet = |ts: i64, fill: &dyn Fn(&mut Packet)| -> Result<()> {
            let mut bytes = Packet::default();
            bytes.msg(1, |p| {
                p.uint(10, 987654);
                p.uint(8, ts as u64 * 1000);
                fill(p)
            });
            sink.write_all(&bytes.0)?;
            Ok(())
        };
        packet(start, &|p| p.uint(13, 1))?;
        for (i, (name, events)) in self.spans.iter_mut().enumerate() {
            let uuid = 0x4d5000000000 + i as u64;
            packet(start, &|p| {
                p.msg(60, |m| {
                    m.uint(1, uuid);
                    m.bytes(2, name.as_bytes())
                })
            })?;
            events.sort_unstable();
            for (t, end, label) in events {
                let kind = if t == end { 3 } else { 1 };
                packet(*t, &|p| {
                    p.msg(11, |m| {
                        m.uint(9, kind);
                        m.uint(11, uuid);
                        m.bytes(23, label.as_bytes())
                    })
                })?;
                if kind == 1 {
                    packet(*end, &|p| {
                        p.msg(11, |m| {
                            m.uint(9, 2);
                            m.uint(11, uuid)
                        })
                    })?;
                }
            }
        }
        packet(start, &|p| {
            p.msg(59, |m| {
                m.msg(12, |v| {
                    v.msg(1, |b| {
                        b.bytes(10, if native { b"ETW CPU" } else { b"ETW CPU + V8" });
                        b.uint(4, 1)
                    })
                })
            });
            p.msg(12, |m| {
                m.msg(17, |s| {
                    s.uint(1, 1);
                    s.bytes(2, if native { b"Windows" } else { b"Windows / V8" })
                });
                m.msg(19, |s| {
                    s.uint(1, 1);
                    s.uint(7, 1)
                });
            });
        })?;
        let mut names = BTreeMap::new();
        let mut stacks = BTreeMap::new();
        self.samples.sort_unstable_by_key(|s| s.0);
        for (t, pid, tid, frames) in self.samples {
            if frames.is_empty() {
                continue;
            }
            let mut chain = Vec::new();
            for name in frames {
                let next = names.len() as u64 + 1;
                let id = *names.entry(name.clone()).or_insert(next);
                if id == next {
                    packet(start, &|p| {
                        p.msg(12, |m| {
                            m.msg(5, |s| {
                                s.uint(1, id);
                                s.bytes(2, name.as_bytes())
                            });
                            m.msg(6, |s| {
                                s.uint(1, id);
                                s.uint(2, id);
                                s.uint(3, 1);
                                s.uint(4, id)
                            });
                        })
                    })?;
                }
                chain.push(id);
            }
            let next = stacks.len() as u64 + 1;
            let id = *stacks.entry(chain.clone()).or_insert(next);
            if id == next {
                packet(start, &|p| {
                    p.msg(12, |m| {
                        m.msg(7, |c| {
                            c.uint(1, id);
                            for f in &chain {
                                c.uint(2, *f)
                            }
                        })
                    })
                })?;
            }
            packet(t, &|p| {
                p.msg(66, |m| {
                    m.uint(2, pid.into());
                    m.uint(3, tid.into());
                    m.uint(4, id)
                })
            })?;
        }
        sink.flush()?;
        Ok(())
    }
}
