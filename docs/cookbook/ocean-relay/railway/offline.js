if (navigator.language.toLowerCase().startsWith('ru')) {
  document.documentElement.lang = 'ru'
  document.querySelector('h1').textContent = 'Компьютер не подключён'
  document.querySelector('p').textContent = 'Откройте «Устройства» в Ocean на компьютере. Выберите «Подключить телефон», затем «Запустить Relay».'
  document.querySelector('button').textContent = 'Повторить'
}
document.querySelector('button').addEventListener('click', () => location.reload())
