// Entry point: feature modules register their hooks on import, then the app boots.
import { boot } from './app.js';
import './live.js';
import './teach.js';

boot().catch((err) => { console.error(err); document.getElementById('overview').innerHTML = `<h2>Piece</h2><p class="muted">Could not reach the server: ${err.message}</p>`; });
