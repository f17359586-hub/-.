import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:shamsi_date/shamsi_date.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

// Set at build time: flutter build apk --dart-define=API_URL=https://api.example.com
const apiUrl = String.fromEnvironment('API_URL', defaultValue: 'http://10.0.2.2:3000');

// ---------- Persian formatting ----------
String fa(Object s) => s.toString().replaceAllMapped(RegExp(r'\d'), (m) => '۰۱۲۳۴۵۶۷۸۹'[int.parse(m[0]!)]);
String faDateTime(String iso) {
  final d = DateTime.parse(iso).toLocal(); final j = Jalali.fromDateTime(d);
  return fa('${j.year}/${j.month.toString().padLeft(2, '0')}/${j.day.toString().padLeft(2, '0')}  ${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}');
}

// ---------- API client (server is the source of truth; no fake success when offline) ----------
class ApiError implements Exception { final String message; final bool offline; ApiError(this.message, {this.offline = false}); }
class Api {
  static const _s = FlutterSecureStorage();
  static String? access, refresh, role, name; static bool verified = true;
  static final offlineNotifier = ValueNotifier<bool>(false);
  static Future<void> restore() async { access = await _s.read(key: 'a'); refresh = await _s.read(key: 'r'); role = await _s.read(key: 'role'); name = await _s.read(key: 'name'); verified = (await _s.read(key: 'v')) != 'false'; }
  static Future<void> _save(Map j) async {
    access = j['accessToken']; refresh = j['refreshToken']; await _s.write(key: 'a', value: access); await _s.write(key: 'r', value: refresh);
    if (j['user'] != null) { role = j['user']['role']; name = j['user']['fullName'] ?? j['user']['full_name']; verified = j['user']['verified'] == true;
      await _s.write(key: 'role', value: role); await _s.write(key: 'name', value: name); await _s.write(key: 'v', value: '$verified'); }
  }
  static Future<dynamic> call(String method, String path, {Object? body, bool retry = true}) async {
    try {
      final req = http.Request(method, Uri.parse('$apiUrl$path'))..headers['content-type'] = 'application/json';
      if (access != null) req.headers['authorization'] = 'Bearer $access';
      if (body != null) req.body = jsonEncode(body);
      final res = await http.Response.fromStream(await req.send().timeout(const Duration(seconds: 15)));
      offlineNotifier.value = false;
      if (res.statusCode == 401 && retry && refresh != null && !path.startsWith('/auth/')) {
        final r = await http.post(Uri.parse('$apiUrl/auth/refresh'), headers: {'content-type': 'application/json'}, body: jsonEncode({'refreshToken': refresh}));
        if (r.statusCode == 200) { await _save(jsonDecode(r.body)); return call(method, path, body: body, retry: false); }
        await logout(local: true); throw ApiError('نشست شما منقضی شده است. دوباره وارد شوید.');
      }
      final j = res.body.isEmpty ? null : jsonDecode(res.body);
      if (res.statusCode >= 400) throw ApiError(_msg(j?['error']));
      return j;
    } on SocketException { offlineNotifier.value = true; throw ApiError('اتصال اینترنت برقرار نیست. عملیات انجام نشد.', offline: true); }
    on TimeoutException { offlineNotifier.value = true; throw ApiError('پاسخی از سرور دریافت نشد. عملیات تأیید نشد.', offline: true); }
  }
  static String _msg(Object? c) => const {
    'invalid_credentials': 'ایمیل یا رمز عبور اشتباه است', 'slot_already_booked': 'این زمان همین الان رزرو شد؛ زمان دیگری انتخاب کنید',
    'email_exists': 'این ایمیل قبلاً ثبت شده است', 'account_not_verified': 'حساب شما هنوز تأیید نشده است', 'forbidden': 'دسترسی مجاز نیست',
  }[c] ?? 'خطا: $c';
  static Future<void> login(String e, String p) async => _save(await call('POST', '/auth/login', body: {'email': e, 'password': p}));
  static Future<void> register(Map b) async => _save(await call('POST', '/auth/register', body: b));
  static Future<void> logout({bool local = false}) async {
    if (!local && refresh != null) { try { await call('POST', '/auth/logout', body: {'refreshToken': refresh}); } catch (_) {} }
    access = refresh = role = null; await _s.deleteAll();
  }
}

void main() async { WidgetsFlutterBinding.ensureInitialized(); await Api.restore(); runApp(const MediCoreApp()); }

class MediCoreApp extends StatefulWidget { const MediCoreApp({super.key}); @override State<MediCoreApp> createState() => _AppState(); }
class _AppState extends State<MediCoreApp> {
  @override Widget build(BuildContext c) {
    ThemeData t(Brightness b) => ThemeData(useMaterial3: true, colorSchemeSeed: const Color(0xFF1565C0), brightness: b,
      materialTapTargetSize: MaterialTapTargetSize.padded, cardTheme: CardThemeData(shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))));
    return MaterialApp(
      title: 'مدی‌کور (دمو)', theme: t(Brightness.light), darkTheme: t(Brightness.dark), themeMode: ThemeMode.system,
      locale: const Locale('fa'), supportedLocales: const [Locale('fa'), Locale('en')], // add English ARB files later for i18n
      localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      builder: (ctx, child) => Directionality(textDirection: TextDirection.rtl, child: Column(children: [
        Expanded(child: child!),
        ValueListenableBuilder<bool>(valueListenable: Api.offlineNotifier, builder: (_, off, __) => off ? Container(width: double.infinity, color: Colors.red.shade700, padding: const EdgeInsets.all(6), child: const Text('حالت آفلاین — تغییرات تا اتصال مجدد ثبت نمی‌شوند', textAlign: TextAlign.center, style: TextStyle(color: Colors.white))) : const SizedBox()),
      ])),
      home: Api.access == null ? const LoginPage() : const HomePage(),
    );
  }
}

void snack(BuildContext c, String m) => ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text(m)));
const roleNames = {'patient': 'بیمار', 'doctor': 'پزشک', 'nurse': 'پرستار', 'admin': 'مدیر بیمارستان', 'reception': 'پذیرش', 'lab': 'آزمایشگاه', 'pharmacy': 'داروخانه', 'emergency': 'اورژانس'};

class LoginPage extends StatefulWidget { const LoginPage({super.key}); @override State<LoginPage> createState() => _LoginState(); }
class _LoginState extends State<LoginPage> {
  final e = TextEditingController(), p = TextEditingController(), n = TextEditingController(), mid = TextEditingController(), sp = TextEditingController();
  bool reg = false, busy = false; String role = 'patient';
  Future<void> go() async {
    setState(() => busy = true);
    try {
      if (reg) { await Api.register({'email': e.text.trim(), 'password': p.text, 'fullName': n.text.trim(), 'role': role, if (role == 'doctor') 'medicalId': mid.text, if (role == 'doctor') 'specialty': sp.text}); }
      else { await Api.login(e.text.trim(), p.text); }
      if (mounted) Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => const HomePage()));
    } on ApiError catch (x) { if (mounted) snack(context, x.message); } finally { if (mounted) setState(() => busy = false); }
  }
  @override Widget build(BuildContext c) => Scaffold(body: SafeArea(child: ListView(padding: const EdgeInsets.all(20), children: [
    const SizedBox(height: 24), const Icon(Icons.local_hospital, size: 64, color: Color(0xFF1565C0)),
    const Center(child: Text('مدی‌کور', style: TextStyle(fontSize: 28, fontWeight: FontWeight.bold))),
    const Center(child: Text('سامانه نمایشی — همه داده‌ها فرضی است', style: TextStyle(color: Colors.grey))), const SizedBox(height: 24),
    if (reg) ...[TextField(controller: n, decoration: const InputDecoration(labelText: 'نام و نام خانوادگی')), const SizedBox(height: 12)],
    TextField(controller: e, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'ایمیل')), const SizedBox(height: 12),
    TextField(controller: p, obscureText: true, decoration: const InputDecoration(labelText: 'رمز عبور')), const SizedBox(height: 12),
    if (reg) ...[DropdownButtonFormField<String>(value: role, decoration: const InputDecoration(labelText: 'نقش'), items: roleNames.entries.map((x) => DropdownMenuItem(value: x.key, child: Text(x.value))).toList(), onChanged: (v) => setState(() => role = v!)),
      if (role == 'doctor') ...[const SizedBox(height: 12), TextField(controller: mid, decoration: const InputDecoration(labelText: 'شماره نظام پزشکی')), const SizedBox(height: 12), TextField(controller: sp, decoration: const InputDecoration(labelText: 'تخصص'))]],
    const SizedBox(height: 20), FilledButton(onPressed: busy ? null : go, style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)), child: Text(reg ? 'ثبت‌نام' : 'ورود')),
    TextButton(onPressed: () => setState(() => reg = !reg), child: Text(reg ? 'حساب دارم' : 'ثبت‌نام')),
  ])));
}

// Generic server-driven list; each role dashboard is a set of these tabs
class Tab_ { final String title, path; final IconData icon; final Widget Function(Map)? tile; final Widget Function(BuildContext)? fab; const Tab_(this.title, this.path, this.icon, {this.tile, this.fab}); }
class ListTab extends StatefulWidget { final Tab_ t; const ListTab(this.t, {super.key}); @override State<ListTab> createState() => _ListState(); }
class _ListState extends State<ListTab> {
  Future<dynamic>? f; WebSocketChannel? ws;
  @override void initState() { super.initState(); f = Api.call('GET', widget.t.path);
    try { ws = WebSocketChannel.connect(Uri.parse('${apiUrl.replaceFirst('http', 'ws')}/ws?token=${Api.access}')); ws!.stream.listen((_) { if (mounted) setState(() => f = Api.call('GET', widget.t.path)); }, onError: (_) {}); } catch (_) {} }
  @override void dispose() { ws?.sink.close(); super.dispose(); }
  Future<void> reload() async { setState(() => f = Api.call('GET', widget.t.path)); await f; }
  @override Widget build(BuildContext c) => RefreshIndicator(onRefresh: reload, child: FutureBuilder(future: f, builder: (_, s) {
    if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
    if (s.hasError) return ListView(children: [Padding(padding: const EdgeInsets.all(24), child: Text((s.error as ApiError).message, textAlign: TextAlign.center))]);
    final d = s.data; final items = d is List ? d : (d as Map).entries.map((e) => {'k': e.key, 'v': e.value}).toList();
    if (items.isEmpty) return ListView(children: const [Padding(padding: EdgeInsets.all(40), child: Center(child: Text('موردی وجود ندارد')))]);
    return ListView(padding: const EdgeInsets.all(12), children: items.map<Widget>((m) => widget.t.tile != null ? widget.t.tile!(m) : Card(child: ListTile(title: Text(_title(m)), subtitle: Text(_sub(m))))).toList());
  }));
  String _title(Map m) => (m['full_name'] ?? m['doctor_name'] ?? m['test_name'] ?? m['title'] ?? m['name'] ?? m['k'] ?? '').toString();
  String _sub(Map m) => m['v'] != null ? fa(m['v']) : m.entries.where((e) => e.value != null && e.value is! Map && e.value is! List && !'${e.key}'.endsWith('id')).take(4).map((e) => '${e.key}: ${e.value.toString().length > 20 && e.value.toString().contains('T') ? faDateTime(e.value) : fa(e.value)}').join('\n');
}

class HomePage extends StatelessWidget {
  const HomePage({super.key});
  List<Tab_> tabs() {
    final apptTile = (Map m) => Builder(builder: (c) => Card(child: ListTile(leading: const Icon(Icons.event), title: Text('${m['doctor_name']} — ${m['department'] ?? ''}'), subtitle: Text('${faDateTime(m['starts_at'])}\nوضعیت: ${m['status']}${Api.role == 'doctor' ? '\nبیمار: ${m['patient_name'] ?? ''}' : ''}'), isThreeLine: true,
      trailing: Api.role == 'patient' && ['confirmed', 'pending'].contains(m['status']) ? IconButton(icon: const Icon(Icons.cancel_outlined), tooltip: 'لغو نوبت', onPressed: () async { try { await Api.call('DELETE', '/appointments/${m['id']}'); if (c.mounted) snack(c, 'نوبت لغو شد'); } on ApiError catch (e) { if (c.mounted) snack(c, e.message); } }) : null)));
    switch (Api.role) {
      case 'patient': return [Tab_('نوبت‌های من', '/appointments/my', Icons.event, tile: apptTile), const Tab_('پزشکان', '/doctors', Icons.medical_services), const Tab_('نسخه‌ها', '/prescriptions', Icons.medication), const Tab_('آزمایش‌ها', '/laboratory/orders', Icons.science), const Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      case 'doctor': return [Tab_('نوبت‌ها', '/appointments/my', Icons.event, tile: apptTile), const Tab_('نسخه‌ها', '/prescriptions', Icons.medication), const Tab_('آزمایش‌ها', '/laboratory/orders', Icons.science), const Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      case 'nurse': return const [Tab_('وظایف', '/nursing/tasks', Icons.checklist), Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      case 'admin': return const [Tab_('آمار', '/admin/stats', Icons.dashboard), Tab_('تخت‌ها', '/beds', Icons.bed), Tab_('کارکنان', '/admin/staff', Icons.badge), Tab_('گزارش ثبت', '/admin/audit-logs', Icons.history)];
      case 'reception': return [Tab_('نوبت‌ها', '/appointments', Icons.event, tile: apptTile), const Tab_('بیماران', '/patients', Icons.people), const Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      case 'lab': return const [Tab_('درخواست‌ها', '/laboratory/orders', Icons.science), Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      case 'pharmacy': return const [Tab_('نسخه‌ها', '/prescriptions', Icons.medication), Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
      default: return const [Tab_('تخت‌ها', '/beds', Icons.bed), Tab_('اعلان‌ها', '/notifications', Icons.notifications)];
    }
  }
  @override Widget build(BuildContext c) {
    final t = tabs();
    return DefaultTabController(length: t.length, child: Scaffold(
      appBar: AppBar(title: Text('${roleNames[Api.role]} — ${Api.name ?? ''}', style: const TextStyle(fontSize: 16)),
        actions: [IconButton(tooltip: 'خروج', icon: const Icon(Icons.logout), onPressed: () async { await Api.logout(); if (c.mounted) Navigator.pushReplacement(c, MaterialPageRoute(builder: (_) => const LoginPage())); })],
        bottom: TabBar(isScrollable: true, tabs: t.map((x) => Tab(icon: Icon(x.icon), text: x.title)).toList())),
      body: Column(children: [
        if (!Api.verified) Container(width: double.infinity, color: Colors.amber.shade200, padding: const EdgeInsets.all(8), child: const Text('حساب حرفه‌ای شما در انتظار تأیید مدیر است؛ دسترسی‌ها محدود است.', textAlign: TextAlign.center, style: TextStyle(color: Colors.black87))),
        Expanded(child: TabBarView(children: t.map((x) => x.path == '/doctors' ? const DoctorsPage() : ListTab(x)).toList()))]),
    ));
  }
}

class DoctorsPage extends StatefulWidget { const DoctorsPage({super.key}); @override State<DoctorsPage> createState() => _DoctorsState(); }
class _DoctorsState extends State<DoctorsPage> {
  String q = ''; Future<dynamic>? f;
  @override void initState() { super.initState(); f = Api.call('GET', '/doctors'); }
  @override Widget build(BuildContext c) => Column(children: [
    Padding(padding: const EdgeInsets.all(12), child: TextField(decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'جستجوی پزشک یا تخصص'), onSubmitted: (v) => setState(() => f = Api.call('GET', '/doctors?q=${Uri.encodeQueryComponent(v)}')))),
    Expanded(child: FutureBuilder(future: f, builder: (_, s) {
      if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
      if (s.hasError) return Center(child: Text((s.error as ApiError).message));
      return ListView(children: (s.data as List).map<Widget>((d) => Card(child: ListTile(leading: const CircleAvatar(child: Icon(Icons.person)), title: Text(d['full_name']), subtitle: Text('${d['specialty'] ?? ''} — ${d['hospital'] ?? ''}'),
        trailing: const Text('رزرو نوبت'), onTap: () => Navigator.push(c, MaterialPageRoute(builder: (_) => SlotsPage(d)))))).toList());
    }))]);
}

class SlotsPage extends StatefulWidget { final Map d; const SlotsPage(this.d, {super.key}); @override State<SlotsPage> createState() => _SlotsState(); }
class _SlotsState extends State<SlotsPage> {
  late Future<dynamic> f; @override void initState() { super.initState(); f = Api.call('GET', '/doctors/${widget.d['id']}/availability'); }
  Future<void> book(Map s) async {
    try { await Api.call('POST', '/appointments', body: {'slotId': s['id']}); if (!mounted) return; snack(context, 'نوبت شما ثبت و تأیید شد'); Navigator.pop(context); }
    on ApiError catch (e) { if (!mounted) return; snack(context, e.message); setState(() => f = Api.call('GET', '/doctors/${widget.d['id']}/availability')); }
  }
  @override Widget build(BuildContext c) => Scaffold(appBar: AppBar(title: Text('نوبت‌های ${widget.d['full_name']}')), body: FutureBuilder(future: f, builder: (_, s) {
    if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
    if (s.hasError) return Center(child: Text((s.error as ApiError).message));
    final l = s.data as List; if (l.isEmpty) return const Center(child: Text('زمان خالی وجود ندارد'));
    return ListView(children: l.map<Widget>((x) => ListTile(leading: const Icon(Icons.schedule), title: Text(faDateTime(x['starts_at'])), trailing: FilledButton(onPressed: () => book(x), child: const Text('رزرو')))).toList());
  }));
}
