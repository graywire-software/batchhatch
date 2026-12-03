#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shobjidl.h>
#include <shlobj.h>
#include <string>
#include <vector>
#include <cstdio>
static void check(bool condition, const char* description) { if (!condition) { fprintf(stderr, "%s (error %lu)\n", description, GetLastError()); ExitProcess(1); } }
static IShellItemArray* selection(const std::vector<std::wstring>& files) {
  std::vector<PCIDLIST_ABSOLUTE> ids;
  for (const auto& file : files) { PIDLIST_ABSOLUTE id=nullptr; check(SUCCEEDED(SHParseDisplayName(file.c_str(), nullptr, &id, 0, nullptr)), "parse selection"); ids.push_back(id); }
  IShellItemArray* items=nullptr;
  check(SUCCEEDED(SHCreateShellItemArrayFromIDLists(static_cast<UINT>(ids.size()), ids.data(), &items)), "create selection");
  for (auto id : ids) CoTaskMemFree(const_cast<PIDLIST_ABSOLUTE>(id));
  return items;
}
int wmain(int argc, wchar_t** argv) {
  // The same test binary serves as the app launch capture in the isolated fixture.
  if (argc==2 && std::wstring(argv[1]).find(L"--shell-request=")==0) {
    auto file=CreateFileW(L"capture.txt", GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
    check(file!=INVALID_HANDLE_VALUE, "capture launch");
    DWORD written=0; WriteFile(file, argv[1], static_cast<DWORD>(wcslen(argv[1])*sizeof(wchar_t)), &written, nullptr); CloseHandle(file); return 0;
  }
  check(argc>=4, "usage: native-command DLL folder file...");
  check(SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED)), "initialize COM");
  auto dll=LoadLibraryW(argv[1]); check(dll!=nullptr, "load DLL");
  auto getClass=reinterpret_cast<HRESULT (WINAPI*)(REFCLSID,REFIID,void**)>(GetProcAddress(dll, "DllGetClassObject"));
  auto canUnload=reinterpret_cast<HRESULT (WINAPI*)()>(GetProcAddress(dll, "DllCanUnloadNow"));
  check(getClass && canUnload && canUnload()==S_OK, "DLL exports/unload");
  CLSID id; CLSIDFromString(L"{8C10BC2D-188C-4ACA-903E-C475B1B9438D}", &id);
  IClassFactory* factory=nullptr; check(SUCCEEDED(getClass(id, IID_PPV_ARGS(&factory))), "class factory");
  IExplorerCommand* command=nullptr; check(SUCCEEDED(factory->CreateInstance(nullptr, IID_PPV_ARGS(&command))), "command instance"); factory->Release();
  check(canUnload()==S_FALSE, "object reference count");
  PWSTR title=nullptr; check(SUCCEEDED(command->GetTitle(nullptr, &title)) && std::wstring(title)==L"Add to batch", "command title"); CoTaskMemFree(title);
  PWSTR icon=nullptr; check(SUCCEEDED(command->GetIcon(nullptr, &icon)) && std::wstring(icon).find(L",-101")!=std::wstring::npos, "command icon"); CoTaskMemFree(icon);
  EXPCMDSTATE state; command->GetState(nullptr, FALSE, &state); check(state==ECS_HIDDEN, "empty selection hidden");
  auto folder=selection({argv[2]}); command->GetState(folder, FALSE, &state); check(state==ECS_HIDDEN && FAILED(command->Invoke(folder, nullptr)), "folder hidden/rejected"); folder->Release();
  auto mixed=selection({argv[2],argv[3]}); command->GetState(mixed, FALSE, &state); check(state==ECS_HIDDEN, "mixed files/folders hidden"); mixed->Release();
  std::vector<std::wstring> paths; for (int i=3;i<argc;++i) paths.emplace_back(argv[i]);
  auto files=selection(paths); command->GetState(files, FALSE, &state); check(state==ECS_ENABLED, "files enabled");
  check(SUCCEEDED(command->Invoke(files, nullptr)), "invoke selected files"); files->Release();
  command->Release(); check(canUnload()==S_OK, "released objects unload"); FreeLibrary(dll); CoUninitialize();
  puts("Native COM title/icon, selection state, lifecycle and Invoke passed."); return 0;
}
