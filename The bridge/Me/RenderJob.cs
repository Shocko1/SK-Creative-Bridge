using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// This process owns one job handle and never looks for processes by name or walks a PID tree.
public sealed class SKRenderJob : IDisposable {
    const uint Suspended = 4, NoWindow = 0x08000000, KillOnClose = 0x2000;
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorking, MaxWorking;
        public uint MaxProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint Faults, Total, Active, Terminated;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
        public IntPtr Process, Thread;
        public uint Pid, Tid;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public ushort Show, Reserved2Size;
        public IntPtr Reserved2, StdIn, StdOut, StdErr;
    }
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job,int info,ref ExtendedLimits limits,int length);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool QueryInformationJobObject(IntPtr job,int info,out Accounting accounting,int length,IntPtr returned);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern bool CreateProcessW(string exe,StringBuilder command,IntPtr process,IntPtr thread,bool inherit,
                                      uint flags,IntPtr environment,string cwd,ref Startup startup,out ProcessInfo child);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool assigned);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr CreateFileW(string path,uint access,uint sharing,IntPtr security,uint creation,uint flags,IntPtr template);

    IntPtr job;
    ProcessInfo child;
    bool assigned;
    static void Check(bool ok, string step) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), step+" failed");
    }
    public uint Start(string exe,string command,string cwd,string cancelPath) {
        if(job!=IntPtr.Zero) throw new InvalidOperationException("Job already running");
        job=CreateJobObjectW(IntPtr.Zero,null);
        Check(job!=IntPtr.Zero,"CreateJobObject");
        var limits=new ExtendedLimits();
        limits.Basic.Flags=KillOnClose;
        Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(limits)),"SetInformationJobObject");
        var startup=new Startup();
        startup.Size=Marshal.SizeOf(startup);
        startup.Flags=1; // STARTF_USESHOWWINDOW
        startup.Show=0;
        Check(CreateProcessW(exe,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,false,
              Suspended|NoWindow,IntPtr.Zero,cwd,ref startup,out child),"CreateProcess");
        try {
            Check(AssignProcessToJobObject(job,child.Process),"AssignProcessToJobObject");
            bool verified;
            Check(IsProcessInJob(child.Process,job,out verified),"IsProcessInJob");
            if(!verified || Active()!=1) throw new InvalidOperationException("Assignment not verified");
            assigned=true;
            if(!System.IO.File.Exists(cancelPath)) Check(ResumeThread(child.Thread)==1,"ResumeThread");
        } catch {
            // Only the suspended process we created is eligible for this fallback.
            TerminateProcess(child.Process,1);
            WaitForSingleObject(child.Process,5000);
            throw;
        } finally {
            CloseHandle(child.Thread);
            child.Thread=IntPtr.Zero;
        }
        return child.Pid;
    }
    public uint Active() {
        Accounting counts;
        Check(QueryInformationJobObject(job,1,out counts,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero),"QueryInformationJobObject");
        return counts.Active;
    }
    public void Cancel() {
        if(!assigned) throw new InvalidOperationException("Job ownership not verified");
        Check(TerminateJobObject(job,1),"TerminateJobObject");
    }
    public uint ExitCode() {
        if(Active()!=0 || WaitForSingleObject(child.Process,1000)!=0) throw new InvalidOperationException("Exit not confirmed");
        uint code;
        Check(GetExitCodeProcess(child.Process,out code),"GetExitCodeProcess");
        return code;
    }
    public static string Probe(string file) {
        IntPtr handle=CreateFileW(file,0xC0000000,0,IntPtr.Zero,3,0,IntPtr.Zero);
        if(handle!=new IntPtr(-1)){CloseHandle(handle);return "free";}
        switch(Marshal.GetLastWin32Error()){
            case 2: case 3: return "missing";
            case 5: return "denied";
            case 32: case 33: return "busy";
            default:return "unknown";
        }
    }
    public void Dispose() {
        if(child.Process!=IntPtr.Zero){CloseHandle(child.Process);child.Process=IntPtr.Zero;}
        if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;}
    }
}


public static class RenderSupervisor {
    static string directory, statePath;
    static System.Web.Script.Serialization.JavaScriptSerializer json=new System.Web.Script.Serialization.JavaScriptSerializer();
    static void Publish(object state) {
        string tmp=System.IO.Path.Combine(directory,Guid.NewGuid().ToString("N")+".tmp");
        System.IO.File.WriteAllText(tmp,json.Serialize(state),new UTF8Encoding(false));
        // A concurrent poll can have a brief share violation. This loop only
        // publishes the snapshot, and never re-enters Job.Start or Job.Cancel.
        for(int n=0;;n++) {
            try {
                if(System.IO.File.Exists(statePath))System.IO.File.Replace(tmp,statePath,null);
                else System.IO.File.Move(tmp,statePath);
                return;
            } catch(System.IO.IOException ex) {
                int code=ex.HResult&65535;
                if((code!=32&&code!=33)||n>=6||!System.IO.File.Exists(tmp))throw;
                Thread.Sleep(2<<n);
            }
        }
    }
    public class Request {
        public string operationId, exe, command;
        public string[] outputs;
    }
    public static int Main() {
        directory=Environment.CurrentDirectory;
        json.MaxJsonLength=64*1024*1024;
        statePath=System.IO.Path.Combine(directory,"state.json");
        string cancel=System.IO.Path.Combine(directory,"cancel.request");
        var req=json.Deserialize<Request>(System.IO.File.ReadAllText(System.IO.Path.Combine(directory,"request.json")));
        var s=new System.Collections.Generic.Dictionary<string,object>();
        s["operationId"]=req.operationId;
        s["status"]="pending";
        s["phase"]="starting";
        s["cancellable"]=false;
        s["isolated"]=false;
        s["supervisorId"]=System.Diagnostics.Process.GetCurrentProcess().Id;
        try {
            Publish(s);
            uint exitCode;
            bool terminated=false;
            using(var job=new SKRenderJob()){
                s["workerId"]=job.Start(req.exe,req.command,directory,cancel);
                s["isolated"]=true;
                s["cancellable"]=true;
                s["phase"]="rendering";
                uint prior=job.Active();
                s["activeProcesses"]=prior;
                Publish(s);
                while(true){
                    uint n=job.Active();
                    if(n==0)break;
                    if(!terminated&&System.IO.File.Exists(cancel)){
                        s["phase"]="cancelRequested";
                        s["cancellable"]=false;
                        Publish(s);
                        job.Cancel();
                        terminated=true;
                    }
                    if(n!=prior){prior=n;s["activeProcesses"]=n;Publish(s);}
                    Thread.Sleep(175);
                }
                exitCode=job.ExitCode();
                uint remaining=job.Active();
                if(remaining!=0)throw new InvalidOperationException("Active workers remain");
                s["activeProcesses"]=remaining;
            }
            s["exitCode"]=exitCode;
            s["terminated"]=terminated;
            s["cancellable"]=false;
            s["phase"]="checkingOutputs";
            string previous=null;
            while(true){
                var outputs=new System.Collections.Generic.List<object>();
                bool waiting=false;
                var paths=new System.Collections.Generic.List<string>();
                foreach(string name in req.outputs){
                    if(System.IO.Path.GetFileName(name)=="frame_[######].png" || System.IO.Path.GetFileName(name)=="frame_[######].tif"){
                        var found=System.IO.Directory.GetFiles(System.IO.Path.GetDirectoryName(name));
                        if(found.Length==0)paths.Add(name);
                        else paths.AddRange(found);
                    } else paths.Add(name);
                }
                foreach(string f in paths){
                    string sharing=SKRenderJob.Probe(f);
                    if(sharing!="free"&&sharing!="missing")waiting=true;
                    outputs.Add(new {path=f,sharing=sharing});
                }
                string sig=json.Serialize(outputs);
                if(previous!=sig){s["outputs"]=outputs;Publish(s);previous=sig;}
                if(!waiting)break;
                Thread.Sleep(600);
            }
            if(exitCode==0){s["phase"]="exited";s["status"]="success";}
            else{
                s["phase"]=terminated?"cancelled":"failed";
                s["status"]="error";
                s["code"]=terminated?"RENDER_CANCELLED":"RENDER_FAILED";
            }
            Publish(s);
            return 0;
        } catch(Exception e){
            s["status"]="error";s["phase"]="failed";s["cancellable"]=false;
            s["code"]=(bool)s["isolated"]?"RENDER_SUPERVISOR_FAILED":"RENDER_ISOLATION_FAILED";
            s["reason"]=e.Message;
            if(e is Win32Exception)s["win32Error"]=((Win32Exception)e).NativeErrorCode;
            Publish(s);
            return 1;
        }
    }
}

