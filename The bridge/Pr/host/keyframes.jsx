/* Shared guards for deliberate edits to an already animated property. */
var PrBridgeKeyframes={
 snapshot:function(prop,readOnlyProof){var out=[],times=prop.getKeys();if(times&&times.length>(readOnlyProof===true?4000:500))throw new Error('TOO_MANY_EXISTING_KEYS');if(times)for(var i=0;i<times.length;i++)out.push({seconds:times[i].seconds,value:prop.getValueAtKey(times[i])});return out;},
 same:function(a,b){if(a.length!==b.length)return false;for(var i=0;i<a.length;i++)if(Math.abs(a[i].seconds-b[i].seconds)>0.000001||!PrBridgeEditing.equal(a[i].value,b[i].value))return false;return true;},
 prepare:function(prop,op){var animated=!!prop.isTimeVarying();if(animated&&op.keyframeMode!=='merge')throw new Error('EXISTING_KEYFRAMES_PROTECTED');return {animated:animated,keys:animated?this.snapshot(prop):[]};},
 assertBefore:function(prop,plan){if(!!prop.isTimeVarying()!==plan.animation.animated)throw new Error('PROPERTY_CHANGED');if(plan.animation.animated){if(!this.same(this.snapshot(prop),plan.animation.keys))throw new Error('KEYFRAMES_CHANGED');}else if(PrBridgeJSON.stringify(prop.getValue())!==PrBridgeJSON.stringify(plan.before))throw new Error('PROPERTY_CHANGED');},
 existingTime:function(keys,seconds){for(var i=0;i<keys.length;i++)if(Math.abs(keys[i].seconds-seconds)<0.000001)return keys[i].seconds;return null;}
};
