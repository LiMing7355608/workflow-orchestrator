using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

internal static class WindowsProviderKey
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("WorkflowOrchestrator:ProviderKey:v1");

    public static int Main(string[] args)
    {
        if (args.Length != 1 || (args[0] != "seal" && args[0] != "open")) return 2;
        byte[] data = null;
        byte[] result = null;
        bool sealing = args[0] == "seal";
        int limit = sealing ? 8192 : 12288;
        var buffer = new byte[limit + 1];
        try
        {
            using (Stream input = Console.OpenStandardInput())
            {
                int total = 0;
                int read;
                while (total < buffer.Length && (read = input.Read(buffer, total, buffer.Length - total)) > 0)
                    total += read;
                if (total == 0 || total > limit) return 2;
                data = new byte[total];
                Buffer.BlockCopy(buffer, 0, data, 0, total);
            }
            // DPAPI protects these bytes directly; no key from Chromium's profile is involved.
            result = sealing
                ? ProtectedData.Protect(data, Entropy, DataProtectionScope.CurrentUser)
                : ProtectedData.Unprotect(data, Entropy, DataProtectionScope.CurrentUser);
            if (result.Length == 0 || result.Length > (sealing ? 12288 : 8192)) return 2;
            using (Stream output = Console.OpenStandardOutput()) output.Write(result, 0, result.Length);
            return 0;
        }
        catch
        {
            // Do not print input, output or platform-specific error details.
            return 1;
        }
        finally
        {
            Array.Clear(buffer, 0, buffer.Length);
            if (data != null) Array.Clear(data, 0, data.Length);
            if (result != null) Array.Clear(result, 0, result.Length);
        }
    }
}
