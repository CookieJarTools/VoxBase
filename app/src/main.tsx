import ReactDOM from 'react-dom/client'
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/jetbrains-mono'
import './theme/tokens.css'
import './theme/global.css'
import './theme/app.css'
import './theme/shell.css'
import App from './App'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(<App />)
