var async = require('async');

function upsertMultipartDoc(modelOwner, options, next){
    if (next === undefined)
    {
        next = options;
        options = null;
    }
    options = options || {};
    async.forEachOfSeries(modelOwner.parts || [], function(part, index, cb){
        part.upsert(options, cb);
    }, next);
}

module.exports = {
    upsertMultipartDoc : upsertMultipartDoc
}