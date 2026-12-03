const fs = require('fs');

const updates = [
  { file: 'Applications/FleetCores/applications/fleet-webapp/package.json', search: 'vite --port 3000', replace: 'vite --port 3031' },
  { file: 'Applications/FleetCores/applications/fleet-admin/package.json', search: 'vite --port 3001', replace: 'vite --port 3032' },
  { file: 'Applications/Engagehub/apps/web/package.json', search: '--host 0.0.0.0"', replace: '--host 0.0.0.0 --port 3041"' },
  { file: 'Applications/POSLedger/apps/ims-user/frontend/package.json', search: '"vite"', replace: '"vite --port 3052"' },
  { file: 'Applications/ERPengine/services/frappe/erpnext/banking/package.json', search: '"vite"', replace: '"vite --port 3061"' },
  { file: 'Applications/Maunguard/apps/web/package.json', search: '"vite"', replace: '"vite --port 3071"' },
  { file: 'Applications/MoneyCore/apps/web/package.json', search: '"npx serve ."', replace: '"npx serve . -l 3081"' },
  { file: 'Applications/Shreemati/apps/web/package.json', search: '"vite"', replace: '"vite --port 3091"' },
  { file: 'Applications/ShopCraft/apps/admin/package.json', search: 'next dev -p 3002', replace: 'next dev -p 3101' },
  { file: 'Applications/ShopCraft/apps/web/zolexora-seller/package.json', search: 'next dev -p 3001', replace: 'next dev -p 3102' },
  { file: 'Applications/ShopCraft/apps/web/zolexora-shop/package.json', search: 'next dev -p 3000', replace: 'next dev -p 3103' },
  { file: 'Applications/ShopCraft/apps/mobile/zolexora-shop/package.json', search: 'expo start --clear --port 8081', replace: 'expo start --clear --port 8083' },
  { file: 'Applications/ShopCraft/apps/mobile/mahila-madel/package.json', search: 'expo start --clear --port 8081', replace: 'expo start --clear --port 8084' },
  { file: 'Applications/ShopCraft/apps/web/mahila-madel/package.json', search: 'PORT=3003 react-scripts start', replace: 'PORT=3104 react-scripts start' }
];

updates.forEach(u => {
  if (fs.existsSync(u.file)) {
    let content = fs.readFileSync(u.file, 'utf8');
    if (content.includes(u.search)) {
      content = content.replace(u.search, u.replace);
      fs.writeFileSync(u.file, content);
      console.log(`Updated ${u.file}`);
    } else {
      console.log(`Search string not found in ${u.file}`);
    }
  } else {
    console.log(`File not found: ${u.file}`);
  }
});
