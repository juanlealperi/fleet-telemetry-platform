// La tarea de ubicación en background DEBE registrarse en el ámbito global, antes de montar la app:
// el SO puede despertar el runtime JS sin UI para entregar ubicaciones.
import './src/infrastructure/background-location-task';

import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
