import { createRoot } from 'react-dom/client';
import CustomerHome from '../../../apps/customer-mini/src/pages/index/index';
import '../../../apps/customer-mini/src/app.scss';
createRoot(document.getElementById('root')!).render(<CustomerHome/>);
