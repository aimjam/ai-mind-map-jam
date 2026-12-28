# Sample (PowerShell): counts the children of the calling node and writes the number to a tag
# Run settings: pass the node and its descendants. The result is written as JSON to the MINDMAP_RESULT file
# Keep this file saved as UTF-8 with BOM, so that PowerShell 5.1 reads non-ASCII text correctly
$in = Get-Content -Raw -Encoding UTF8 $env:MINDMAP_INPUT | ConvertFrom-Json
$kids = $in.node.children
if ($null -eq $kids) {
  # No child data (only the node itself was passed). @($null).Count would be 1, so report it instead of counting
  $result = @{ notify = 'No child data was passed. In Run settings… on the References tab, set Input data to “Node and descendants”.'; level = 'warn' }
} else {
  $n = @($kids).Count
  $result = @{ node = @{ attrs = @{ 'Children' = $n } }; notify = '"{0}" has {1} children' -f $in.node.text, $n }
}
[IO.File]::WriteAllText($env:MINDMAP_RESULT, ($result | ConvertTo-Json -Depth 5 -Compress), (New-Object Text.UTF8Encoding $false))
Write-Output $result.notify
