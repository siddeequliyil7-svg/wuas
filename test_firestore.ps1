[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try {
    $wc = New-Object Net.WebClient
    $url = "https://firestore.googleapis.com/v1/projects/wuas-62286/databases/(default)/documents/articles?key=AIzaSyBKLQvflhUINvQk1n4BCW5fsUZiirOeh7k"
    $res = $wc.DownloadString($url)
    Set-Content -Path "test_output.json" -Value $res
    Write-Host "DOWNLOAD_SUCCESS"
} catch {
    $err = $_.Exception.ToString()
    Set-Content -Path "test_output.json" -Value $err
    Write-Host "DOWNLOAD_ERROR"
}
