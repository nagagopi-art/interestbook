# Rebuilds InterestBook.apk and InterestBook.aab after a change to the frontend or Android project.
$ErrorActionPreference = 'Continue'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
Push-Location $PSScriptRoot
try {
    # Avast's HTTPS scanning uses its own certificate, which Java does not know.
    # Trust it for this build only, next to Java's normal certificates.
    $avast = 'C:\ProgramData\Avast Software\Avast\wscert.pem'
    if (Test-Path $avast) {
        New-Item -ItemType Directory -Force android\build | Out-Null
        $trust = "$PSScriptRoot\android\build\truststore"
        Copy-Item "$env:JAVA_HOME\lib\security\cacerts" $trust -Force
        & "$env:JAVA_HOME\bin\keytool.exe" -importcert -noprompt -alias avast -file $avast -keystore $trust -storepass changeit
        if ($LASTEXITCODE) { throw 'Could not add the Avast certificate' }
        $env:JAVA_TOOL_OPTIONS = "-Djavax.net.ssl.trustStore=$($trust -replace '\\','/') -Djavax.net.ssl.trustStorePassword=changeit"
    }
    npx cap sync android
    if ($LASTEXITCODE) { throw 'cap sync failed' }
    Set-Location android
    .\gradlew.bat assembleDirect bundleRelease --no-daemon --console=plain
    if ($LASTEXITCODE) { throw 'Gradle build failed' }
    Copy-Item app\build\outputs\apk\direct\app-direct.apk ..\..\InterestBook.apk -Force
    # The server gives this copy to phones that tap Update.
    $built = (Get-Content app\build\outputs\apk\direct\output-metadata.json -Raw | ConvertFrom-Json).elements[0]
    New-Item -ItemType Directory -Force ..\..\server\download | Out-Null
    Copy-Item app\build\outputs\apk\direct\app-direct.apk ..\..\server\download\InterestBook.apk -Force
    [IO.File]::WriteAllText("$PSScriptRoot\..\server\download\version.json", "{ ""code"": $($built.versionCode), ""name"": ""$($built.versionName)"" }`n")
    # The Play Store takes this file instead of the APK.
    Copy-Item app\build\outputs\bundle\release\app-release.aab ..\..\InterestBook.aab -Force
    Write-Host 'Done: InterestBook.apk and InterestBook.aab'
} finally { Pop-Location }
