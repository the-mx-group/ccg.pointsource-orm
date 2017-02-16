var async = require('async');

function upsertMultipartDoc(doc,modelOwner, options, next){
    if (next === undefined)
    {
        next = options;
        options = nul;
    }
    options = options || {};
    var pkg = modelOwner.getPackage();

    async.forEachOfSeries(pkg.multipart || [], function(part, index, cb){
        var model = part.model;
        var modelPart = modelOwner.getModel(model);
        if (!modelPart)
        {
            return cb('Model not found: ' + model);
        }
        modelPart.upsert(doc, cb);
    }, next);
}

module.exports = {
    upsertMultipartDoc : upsertMultipartDoc
}