#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string>
// An app-identity anchor for the sparse package. The shell DLL handles selections.
int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  std::wstring file(32768, L'\0');
  DWORD count=GetModuleFileNameW(nullptr, file.data(), static_cast<DWORD>(file.size()));
  if (!count || count>=file.size()) return 1; file.resize(count);
  for (int i=0; i<3; ++i) file.resize(file.find_last_of(L"\\/"));
  std::wstring executable=file+L"\\batchhatch.exe", command=L"\""+executable+L"\"";
  STARTUPINFOW startup={}; startup.cb=sizeof(startup); PROCESS_INFORMATION process={};
  if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, FALSE, 0, nullptr, file.c_str(), &startup, &process)) return 1;
  CloseHandle(process.hThread); CloseHandle(process.hProcess); return 0;
}
