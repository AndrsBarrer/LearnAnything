// Plain CommonJS so it runs (and explains) even on old Node versions.
var major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error('\nThis app needs Node 20+ (you are on ' + process.version + ').');
  console.error('Run:  nvm use   (reads .nvmrc)   then  npm run dev\n');
  process.exit(1);
}
