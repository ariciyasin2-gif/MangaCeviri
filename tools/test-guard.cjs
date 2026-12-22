// Tarayıcı testleri için ortak koruma: takılan test sessizce beklemez, son adımını bildirip kapanır.
const annotate = text => {
  // GitHub, ::error:: satırını çalışma sayfasında hata notu olarak gösterir.
  if (process.env.GITHUB_ACTIONS) console.error('::error::' + text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A'));
};

function guard(name, minutes) {
  let last = 'henüz adım tamamlanmadı', failure = '';
  const log = console.log;
  console.log = (...args) => {
    if (String(args[0]).startsWith('PASS')) last = String(args[0]);
    log(...args);
  };
  const timer = setTimeout(() => {
    const text = `${name} ${minutes} dakikada bitmedi. Son adım: ${last}` + (failure ? `\nKapanıştan önceki hata: ${failure}` : '') +
      `\nAçık kaynaklar: ${[...new Set(process.getActiveResourcesInfo())].join(', ')}`;
    console.error(text);
    annotate(text);
    process.exit(1);
  }, minutes * 60000);
  timer.unref();
  return {
    // Temizlikten önce çağrılır; kapanış takılsa bile asıl hata görünür.
    failed(error) {
      failure = String(error?.stack || error);
      console.error(error);
      annotate(`${name}: son adım: ${last}\n${failure}`);
    },
  };
}

// Tarayıcının açık bıraktığı bağlantılar server.close() çağrısını bekletebilir.
const closeServer = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

module.exports = {guard, closeServer};
