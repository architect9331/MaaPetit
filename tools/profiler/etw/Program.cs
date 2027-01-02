using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Etlx;
using Microsoft.Diagnostics.Tracing.Parsers.Kernel;
using System.Text.Json;
using System.Diagnostics;
using var log = TraceLog.OpenOrConvert(args[0]);
var pids = args[1].Split(",").Select(int.Parse).ToHashSet();
using var o = File.CreateText(args[2]);
var frames = new Dictionary<(string?, ulong), int>();
var codes = new List<object>();
var stacks = new Dictionary<CallStackIndex, int>();
var all = new List<int[]>();
int InternStack(TraceCallStack? s)
{
    if (s == null) return -1;
    if (stacks.TryGetValue(s.CallStackIndex, out int v)) return v;
    var l = new List<int>();
    var key = s.CallStackIndex;
    while (s != null && l.Count < 110)
    {
        var c = s.CodeAddress;
        var addr = c.Address;
        if (!frames.TryGetValue((c.ModuleName, addr), out int f))
        {
            f = frames.Count;
            frames[(c.ModuleName, addr)] = f;
            codes.Add(new object[] { c.ModuleName ?? "?", addr - (c.ModuleFile?.ImageBase ?? 0) });
        }
        l.Add(f);
        s = s.Caller;
    }
    stacks[key] = all.Count;
    all.Add(l.ToArray());
    return all.Count - 1;
}
// WGC and Python need absolute QPC ticks, not milliseconds relative to this ETL.
#pragma warning disable CS0618
foreach (var e in log.Events)
{
    if (e is SampledProfileTraceData sp && pids.Contains(sp.ProcessID))
        o.WriteLine($"{e.TimeStampQPC} {sp.ProcessID} {e.ThreadID} cpu {InternStack(e.CallStack())} 0");
    if (e is CSwitchTraceData c)
    {
        if (pids.Contains(c.OldProcessID)) o.WriteLine($"{e.TimeStampQPC} {c.OldProcessID} {c.OldThreadID} out {InternStack(c.BlockingStack() == CallStackIndex.Invalid ? null : log.CallStacks[c.BlockingStack()])} {c.OldThreadWaitReason}");
        if (pids.Contains(c.NewProcessID)) o.WriteLine($"{e.TimeStampQPC} {c.NewProcessID} {c.NewThreadID} in -1 none");
    }
}
#pragma warning restore CS0618
File.WriteAllText(args[2] + ".json", JsonSerializer.Serialize(new { codes, all, freq = Stopwatch.Frequency }));
Console.WriteLine($"{codes.Count} addresses, {all.Count} stacks");
