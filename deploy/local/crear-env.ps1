# Crea deploy\local\.env a partir de .env.ejemplo con claves nuevas al azar (lo llama iniciar.bat).
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
function AlAzar([int]$n) { $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }
$clave = 'Radar-' + (AlAzar 5)
$texto = Get-Content (Join-Path $aqui '.env.ejemplo')
$texto = $texto -replace '^AUTH_SECRET=.*', ('AUTH_SECRET=' + (AlAzar 32))
$texto = $texto -replace '^VIGILANCIA_KEY=.*', ('VIGILANCIA_KEY=' + (AlAzar 32))
$texto = $texto -replace '^SUPREMO_PASSWORD=.*', ('SUPREMO_PASSWORD=' + $clave)
[IO.File]::WriteAllLines((Join-Path $aqui '.env'), $texto, (New-Object Text.UTF8Encoding $false))
Write-Host '== Se creo deploy\local\.env con claves nuevas.'
Write-Host ('   Usuario: supremo@radartributaria.com    Contrasena: ' + $clave + '   (anotala; tambien esta en ese archivo)')
