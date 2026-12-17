$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.Speech
  Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Speech.Recognition;
using System.Threading;
public static class LumoSpeech {
  static readonly object Gate = new object();
  static string Quote(string value) {
    var result = new System.Text.StringBuilder("\"");
    foreach (char c in value) result.Append("\\u" + ((int)c).ToString("x4"));
    return result.Append("\"").ToString();
  }
  static void Emit(string kind, string text) {
    lock(Gate) { Console.WriteLine("{\"kind\":" + Quote(kind) + ",\"text\":" + Quote(text) + "}"); Console.Out.Flush(); }
  }
  public static void Run(string language) {
    var culture = CultureInfo.GetCultureInfo(language);
    RecognizerInfo info = null;
    foreach (var installed in SpeechRecognitionEngine.InstalledRecognizers())
      if (installed.Culture.Name.Equals(culture.Name, StringComparison.OrdinalIgnoreCase)) { info = installed; break; }
    if (info == null) { Emit("error", "没有安装对应语言的 Windows 语音识别包。请在系统设置中安装该语言的语音功能后重试。"); return; }
    using (var engine = new SpeechRecognitionEngine(info)) {
      var phrases = new List<string>();
      var done = new ManualResetEvent(false);
      bool completionFailed = false;
      engine.LoadGrammar(new DictationGrammar());
      engine.SetInputToDefaultAudioDevice();
      engine.SpeechHypothesized += (s,e) => { lock(Gate) Emit("partial", string.Join(" ", phrases.ToArray()) + (phrases.Count > 0 ? " " : "") + e.Result.Text); };
      engine.SpeechRecognized += (s,e) => { lock(Gate) { phrases.Add(e.Result.Text); var full = string.Join(" ", phrases.ToArray()); Emit("partial", full); Console.WriteLine("{\"kind\":\"utterance\",\"text\":" + Quote(full) + ",\"utterance\":" + Quote(e.Result.Text) + "}"); Console.Out.Flush(); } };
      engine.AudioLevelUpdated += (s,e) => { lock(Gate) { Console.WriteLine("{\"kind\":\"level\",\"level\":" + (e.AudioLevel / 100.0).ToString(CultureInfo.InvariantCulture) + "}"); Console.Out.Flush(); } };
      engine.RecognizeCompleted += (s,e) => { completionFailed = e.Error != null || e.Cancelled; done.Set(); };
      engine.RecognizeAsync(RecognizeMode.Multiple);
      Emit("ready", "");
      string command;
      while ((command = Console.ReadLine()) != null) {
        if (command == "cancel") { engine.RecognizeAsyncCancel(); done.WaitOne(2000); return; }
        if (command == "stop") {
          engine.RecognizeAsyncStop();
          if (!done.WaitOne(6000)) { engine.RecognizeAsyncCancel(); Emit("error", "语音识别停止超时，请重试。"); return; }
          if (completionFailed) { Emit("error", "系统语音识别未完成，文字已保留，请检查后重试。"); return; }
          lock(Gate) { Console.WriteLine("{\"kind\":\"final\",\"confirmed\":true,\"text\":" + Quote(string.Join(" ", phrases.ToArray())) + ",\"utterance\":" + Quote(phrases.Count > 0 ? phrases[phrases.Count-1] : "") + "}"); Console.Out.Flush(); }
          return;
        }
      }
      engine.RecognizeAsyncCancel(); done.WaitOne(2000);
    }
  }
}
'@
  [LumoSpeech]::Run($args[0])
} catch {
  @{kind='error';text=('无法启动 Windows 语音识别。请检查麦克风权限与语音识别语言包。' + $_.Exception.Message)} | ConvertTo-Json -Compress
  exit 1
}
