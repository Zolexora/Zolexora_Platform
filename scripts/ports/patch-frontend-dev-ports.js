const fs = require('fs');

const updates = [
  { file: 'apps/platform-core/zolexora-tms/apps/tms-web/package.json', search: 'vite --port 3000', replace: 'vite --port 3031' },
  { file: 'apps/platform-core/zolexora-tms/apps/tms-admin/package.json', search: 'vite --port 3001', replace: 'vite --port 3032' },
  { file: 'apps/platform-core/zolexora-engage/apps/web/package.json', search: '--host 0.0.0.0"', replace: '--host 0.0.0.0 --port 3041"' },
  { file: 'apps/platform-core/zolexora-ims/apps/ims-user/frontend/package.json', search: '"vite"', replace: '"vite --port 3052"' },
  { file: 'apps/platform-core/zolexora-erp/services/frappe/erpnext/banking/package.json', search: '"vite"', replace: '"vite --port 3061"' },
  { file: 'apps/platform-apps/maunkavach/apps/web/package.json', search: '"vite"', replace: '"vite --port 3071"' },
  { file: 'apps/platform-apps/clarityfi/apps/web/package.json', search: '"npx serve ."', replace: '"npx serve . -l 3081"' },
  { file: 'apps/platform-core/zolexora-ai/apps/web/package.json', search: '"vite"', replace: '"vite --port 3091"' },
  { file: 'apps/platform-core/zolexora-shop/apps/admin/package.json', search: 'next dev -p 3002', replace: 'next dev -p 3101' },
  { file: 'apps/platform-core/zolexora-shop/apps/web/zolexora-seller/package.json', search: 'next dev -p 3001', replace: 'next dev -p 3102' },
  { file: 'apps/platform-core/zolexora-shop/apps/web/zolexora-shop/package.json', search: 'next dev -p 3000', replace: 'next dev -p 3103' },
  { file: 'apps/platform-core/zolexora-shop/apps/mobile/zolexora-shop/package.json', search: 'expo start --clear --port 8081', replace: 'expo start --clear --port 8083' },
  { file: 'apps/platform-core/zolexora-shop/apps/mobile/mahila-madel/package.json', search: 'expo start --clear --port 8081', replace: 'expo start --clear --port 8084' },
  { file: 'apps/platform-core/zolexora-shop/apps/web/mahila-madel/package.json', search: 'PORT=3003 react-scripts start', replace: 'PORT=3104 react-scripts start' }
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
