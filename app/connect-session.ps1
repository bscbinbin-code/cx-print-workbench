# Unwraps the Chromium/Electron storage key that Bambu Connect protects with
# DPAPI and prints it as base64 on stdout. The key never leaves this process and
# is used once by the workbench to decrypt Connect's stored session token.
Add-Type -AssemblyName System.Security
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class CxPrintDpapi {
    [DllImport("crypt32.dll", SetLastError = true)]
    public static extern bool CryptUnprotectData(ref DATA_BLOB pDataIn, IntPtr ppszDataDescr,
        ref DATA_BLOB pOptionalEntropy, IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags,
        ref DATA_BLOB pDataOut);
    [StructLayout(LayoutKind.Sequential)]
    public struct DATA_BLOB { public int cbData; public IntPtr pbData; }
}
"@

function Unprotect([byte[]]$data) {
    $input = New-Object CxPrintDpapi+DATA_BLOB
    $input.cbData = $data.Length
    $input.pbData = [Runtime.InteropServices.Marshal]::AllocHGlobal($data.Length)
    [Runtime.InteropServices.Marshal]::Copy($data, 0, $input.pbData, $data.Length)
    $entropy = New-Object CxPrintDpapi+DATA_BLOB
    $output = New-Object CxPrintDpapi+DATA_BLOB
    $ok = [CxPrintDpapi]::CryptUnprotectData([ref]$input, [IntPtr]::Zero, [ref]$entropy,
        [IntPtr]::Zero, [IntPtr]::Zero, 0, [ref]$output)
    if (-not $ok) { throw "CryptUnprotectData failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
    $buffer = New-Object byte[] $output.cbData
    [Runtime.InteropServices.Marshal]::Copy($output.pbData, $buffer, 0, $output.cbData)
    [Runtime.InteropServices.Marshal]::FreeHGlobal($input.pbData)
    return $buffer
}

$encrypted = [Convert]::FromBase64String($env:CXPRINT_CONNECT_KEY)
if ($encrypted.Length -le 5) { throw 'Unexpected storage key layout.' }
$key = Unprotect ($encrypted[5..($encrypted.Length - 1)])
[Console]::Out.Write([Convert]::ToBase64String($key))
