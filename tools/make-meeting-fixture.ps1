# Renders a scripted three-person meeting with the Windows voices David, Mark
# and Zira, one WAV per line, plus a manifest of who said what. Used by
# tools/test-speakers.js to measure how often speakers are told apart.
#
#   powershell -File tools/make-meeting-fixture.ps1 <outDir>
param([Parameter(Mandatory = $true)][string]$OutDir)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $OutDir | Out-Null

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
  Select-Object -First 1
function Await($op, [Type]$type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result
}

$voices = @{}
foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) {
  foreach ($n in 'David', 'Mark', 'Zira') { if ($v.DisplayName -match $n) { $voices[$n] = $v } }
}

$script = @(
  @('David', 'Okay, thanks everyone for joining. Let us go through the launch plan for next month.'),
  @('Zira',  'Sounds good. I have the latest numbers from the marketing team ready to share.'),
  @('Mark',  'Before we start, can someone confirm whether the budget was approved on Friday?'),
  @('David', 'Yes, finance signed it off. We have the full amount we asked for.'),
  @('Mark',  'Great.'),
  @('Zira',  'So the campaign starts on the third, with paid social running for two weeks.'),
  @('Mark',  'What is the target for sign ups in that first fortnight?'),
  @('Zira',  'We are aiming for about four thousand, based on the last two launches.'),
  @('David', 'That feels ambitious, but I think it is doable if the landing page is ready in time.'),
  @('Mark',  'The landing page is my area. Design is finished and engineering starts on Monday.'),
  @('Zira',  'Can we get a preview link by Wednesday so I can brief the agency?'),
  @('Mark',  'Yes, I will send it over on Wednesday morning.'),
  @('David', 'Perfect. Any risks we should be worried about?'),
  @('Zira',  'The main one is the press embargo. If it slips, our announcement loses its impact.'),
  @('Mark',  'Okay.'),
  @('David', 'Let us keep an eye on that and check in again on Thursday.'),
  @('Zira',  'I will set up the meeting and send the invite this afternoon.'),
  @('Mark',  'Thanks, talk to you all on Thursday.')
)

$manifest = @()
$i = 0
foreach ($line in $script) {
  $i++
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $synth.Voice = $voices[$line[0]]
  $stream = Await ($synth.SynthesizeTextToStreamAsync($line[1])) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = Await ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
  $bytes = New-Object byte[] $stream.Size
  $reader.ReadBytes($bytes)
  $file = Join-Path $OutDir ('{0:D2}-{1}.wav' -f $i, $line[0])
  [IO.File]::WriteAllBytes($file, $bytes)
  $manifest += [pscustomobject]@{ file = (Split-Path $file -Leaf); speaker = $line[0]; text = $line[1] }
}
$manifest | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $OutDir 'manifest.json')
"wrote $i lines to $OutDir"
