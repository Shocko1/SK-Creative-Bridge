'use strict';
module.exports=require('../shared/legacy-wire.cjs').create('ae');
if(require.main===module)module.exports.main();
