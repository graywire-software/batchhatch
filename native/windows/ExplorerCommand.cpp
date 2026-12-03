#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shobjidl.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <string>
#include <vector>
#include <new>

// This DLL only hands a selection to the app. No image or document work runs here.
static HMODULE module;
static LONG objects = 0;
static const CLSID CommandId = {0x8c10bc2d,0x188c,0x4aca,{0x90,0x3e,0xc4,0x75,0xb1,0xb9,0x43,0x8d}};
static std::wstring modulePath() {
  std::wstring value(32768, L'\0');
  DWORD length = GetModuleFileNameW(module, value.data(), static_cast<DWORD>(value.size()));
  if (!length || length >= value.size()) return {};
  value.resize(length); return value;
}
static std::wstring parent(std::wstring value) { auto slash=value.find_last_of(L"\\/"); return slash==std::wstring::npos ? L"" : value.substr(0, slash); }
static void jsonString(std::wstring& json, const wchar_t* value) {
  json += L'"';
  for (; *value; ++value) {
    if (*value == L'"' || *value == L'\\') { json += L'\\'; json += *value; }
    else if (*value < 32) { wchar_t escaped[7]; swprintf(escaped, 7, L"\\u%04x", static_cast<unsigned>(*value)); json += escaped; }
    else json += *value;
  }
  json += L'"';
}
static HRESULT handoff(IShellItemArray* items) {
  DWORD count=0; HRESULT hr=items->GetCount(&count);
  if (FAILED(hr)) return hr;
  if (!count || count>10000) return E_INVALIDARG;
  std::wstring json=L"{\"format\":\"batchhatch-shell-selection\",\"version\":1,\"files\":[";
  for (DWORD index=0; index<count; ++index) {
    IShellItem* item=nullptr; PWSTR name=nullptr;
    hr=items->GetItemAt(index, &item);
    if (FAILED(hr)) return hr;
    hr=item->GetDisplayName(SIGDN_FILESYSPATH, &name); item->Release();
    if (FAILED(hr)) return hr;
    if (index) json+=L','; jsonString(json, name); CoTaskMemFree(name);
    if (json.size()>4*1024*1024) return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
  }
  json+=L"]}";
  int length=WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, json.data(), static_cast<int>(json.size()), nullptr, 0, nullptr, nullptr);
  if (!length || length>8*1024*1024) return E_INVALIDARG;
  std::vector<char> utf8(length);
  if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, json.data(), static_cast<int>(json.size()), utf8.data(), length, nullptr, nullptr)) return HRESULT_FROM_WIN32(GetLastError());
  PWSTR local=nullptr; hr=SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local);
  if (FAILED(hr)) return hr;
  std::wstring directory=std::wstring(local)+L"\\batchhatch"; CoTaskMemFree(local);
  for (int level=0; level<2; ++level) {
    if (!CreateDirectoryW(directory.c_str(), nullptr) && GetLastError()!=ERROR_ALREADY_EXISTS) return HRESULT_FROM_WIN32(GetLastError());
    DWORD attributes=GetFileAttributesW(directory.c_str());
    if (attributes==INVALID_FILE_ATTRIBUTES || !(attributes&FILE_ATTRIBUTE_DIRECTORY) || (attributes&FILE_ATTRIBUTE_REPARSE_POINT)) return E_ACCESSDENIED;
    if (!level) directory+=L"\\shell-requests";
  }
  GUID id; hr=CoCreateGuid(&id); if (FAILED(hr)) return hr;
  wchar_t token[40]; StringFromGUID2(id, token, 40);
  std::wstring uuid(token+1, 36), request=directory+L"\\"+uuid+L".json";
  HANDLE file=CreateFileW(request.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_TEMPORARY, nullptr);
  if (file==INVALID_HANDLE_VALUE) return HRESULT_FROM_WIN32(GetLastError());
  DWORD written=0; BOOL success=WriteFile(file, utf8.data(), length, &written, nullptr);
  DWORD error=success && written==static_cast<DWORD>(length) ? ERROR_SUCCESS : ERROR_WRITE_FAULT;
  CloseHandle(file);
  if (error) { DeleteFileW(request.c_str()); return HRESULT_FROM_WIN32(error); }
  std::wstring root=parent(parent(parent(modulePath()))), executable=root+L"\\batchhatch.exe";
  // Portable registration keeps only the shell DLL in a stable per-user folder.
  // Its launcher remains the original portable EXE, never an extraction directory.
  wchar_t target[32768];
  if (GetPrivateProfileStringW(L"Launch", L"Executable", L"", target, 32768, (parent(modulePath())+L"\\shell.ini").c_str())) {
    executable=target; root=parent(executable);
  }
  std::wstring command=L"\""+executable+L"\" --shell-request="+uuid;
  STARTUPINFOW startup={}; startup.cb=sizeof(startup);
  PROCESS_INFORMATION process={};
  success=CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_UNICODE_ENVIRONMENT, nullptr, root.c_str(), &startup, &process);
  if (!success) { error=GetLastError(); DeleteFileW(request.c_str()); return HRESULT_FROM_WIN32(error); }
  CloseHandle(process.hThread); CloseHandle(process.hProcess);
  return S_OK;
}
class Command final : public IExplorerCommand {
  LONG references=1;
public:
  Command() { InterlockedIncrement(&objects); }
  ~Command() { InterlockedDecrement(&objects); }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** result) override {
    if (!result) return E_POINTER; *result=nullptr;
    if (iid==IID_IUnknown || iid==IID_IExplorerCommand) { *result=static_cast<IExplorerCommand*>(this); AddRef(); return S_OK; }
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&references); }
  ULONG STDMETHODCALLTYPE Release() override { ULONG count=InterlockedDecrement(&references); if (!count) delete this; return count; }
  HRESULT STDMETHODCALLTYPE GetTitle(IShellItemArray*, PWSTR* title) override { return SHStrDupW(L"Add to batch", title); }
  HRESULT STDMETHODCALLTYPE GetIcon(IShellItemArray*, PWSTR* icon) override { try { return SHStrDupW((modulePath()+L",-101").c_str(), icon); } catch (...) { return E_OUTOFMEMORY; } }
  HRESULT STDMETHODCALLTYPE GetToolTip(IShellItemArray*, PWSTR* tip) override { return SHStrDupW(L"Open these files in a new batchhatch window", tip); }
  HRESULT STDMETHODCALLTYPE GetCanonicalName(GUID* id) override { if (!id) return E_POINTER; *id=CommandId; return S_OK; }
  HRESULT STDMETHODCALLTYPE GetState(IShellItemArray* items, BOOL, EXPCMDSTATE* state) override {
    if (!state) return E_POINTER; *state=ECS_HIDDEN; if (!items) return S_OK;
    DWORD count=0; SFGAOF all=0;
    // ZIP files are both FOLDER and STREAM in the shell namespace. They are
    // regular files and can still be renamed; real directories have no stream.
    const SFGAOF required=SFGAO_FILESYSTEM|SFGAO_STREAM;
    if (SUCCEEDED(items->GetCount(&count)) && count && count<=10000 &&
        SUCCEEDED(items->GetAttributes(SIATTRIBFLAGS_AND, required, &all)) && (all&required)==required) *state=ECS_ENABLED;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE Invoke(IShellItemArray* items, IBindCtx*) override {
    if (!items) return E_INVALIDARG;
    try { EXPCMDSTATE state; GetState(items, TRUE, &state); return state==ECS_ENABLED ? handoff(items) : E_INVALIDARG; }
    catch (...) { return E_OUTOFMEMORY; }
  }
  HRESULT STDMETHODCALLTYPE GetFlags(EXPCMDFLAGS* flags) override { if (!flags) return E_POINTER; *flags=ECF_DEFAULT; return S_OK; }
  HRESULT STDMETHODCALLTYPE EnumSubCommands(IEnumExplorerCommand** commands) override { if (commands) *commands=nullptr; return E_NOTIMPL; }
};
class Factory final : public IClassFactory {
  LONG references=1;
public:
  Factory() { InterlockedIncrement(&objects); }
  ~Factory() { InterlockedDecrement(&objects); }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** result) override {
    if (!result) return E_POINTER; *result=nullptr;
    if (iid==IID_IUnknown || iid==IID_IClassFactory) { *result=static_cast<IClassFactory*>(this); AddRef(); return S_OK; } return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&references); }
  ULONG STDMETHODCALLTYPE Release() override { ULONG count=InterlockedDecrement(&references); if (!count) delete this; return count; }
  HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID iid, void** result) override {
    if (outer) return CLASS_E_NOAGGREGATION;
    auto command=new(std::nothrow) Command; if (!command) return E_OUTOFMEMORY;
    HRESULT hr=command->QueryInterface(iid, result); command->Release(); return hr;
  }
  HRESULT STDMETHODCALLTYPE LockServer(BOOL lock) override { if (lock) InterlockedIncrement(&objects); else InterlockedDecrement(&objects); return S_OK; }
};
extern "C" HRESULT __stdcall DllGetClassObject(REFCLSID clsid, REFIID iid, void** result) {
  if (!result) return E_POINTER; *result=nullptr;
  if (clsid!=CommandId) return CLASS_E_CLASSNOTAVAILABLE;
  auto factory=new(std::nothrow) Factory; if (!factory) return E_OUTOFMEMORY;
  HRESULT hr=factory->QueryInterface(iid, result); factory->Release(); return hr;
}
extern "C" HRESULT __stdcall DllCanUnloadNow() { return objects ? S_FALSE : S_OK; }
BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID) { if (reason==DLL_PROCESS_ATTACH) { module=instance; DisableThreadLibraryCalls(instance); } return TRUE; }
