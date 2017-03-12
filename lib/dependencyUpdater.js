var _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
    fs = require('fs');

function updateDependencies(instance, options, next) {
    if (next === undefined)
    {
        next = options;
        options = null;
    }
    options = options || {};

    var pkg = instance.Model.getPackage();
    var deps = pkg['dependencies'];
    if (!deps) {
        return next();
    }
    async.each(deps, function (dep, callback) {
        var depModelName = dep.model;
        var depModel = instance.Model.getModel(depModelName);
        if (!depModel)
        {
            return callback(util.format('Dependency model: %s, not found', depModelName));
        }

        instance.toJson(function(err, instanceDoc){
            if (err){
                return callback(err);
            }

            var refs = dep.$refs;
            async.each(refs, function (ref, refCallback) {
                var modelName = ref.model;
                // Set up the keys into a query
                var query = {};
                _.forEach(ref.keys, function (target, source) {
                    query[target] = instance.getValue(source);
                });
                var refModel = instance.Model.getModel(modelName);
                if (refModel) {
                    refModel.findOne(query, function (err, results) {
                        if (err) {
                            return refCallback(err);
                        }
                        if (results.length === 0){
                            return callback(util.format('Record of type: %s, not found for query: %s', modelName, JSON.stringify(query)));
                        }
                        if (results.length > 1) {
                            return refCallback('Too many candidates');
                        }
                        if (results.length === 1) {
                            instanceDoc = _.extend({}, results[0], instanceDoc);
                        }
                        // Should we flag a missing record as bad?
                        refCallback();
                    });
                }


            }, function (err) {
                if (err){
                    return next(err);
                }
                // Resolve the bindings
                var bindings = dep.bindings;
                if (bindings)
                {
                    _.forEach(bindings, function(binding){
                        var source = binding.source;
                        var target = binding.target;
                        var value = instanceDoc[source];
                        if (value && target)
                        {
                            instanceDoc[target] = value;
                            delete instanceDoc[source];
                        }
                    })
                }
                depModel.upsert(instanceDoc, _.extend({}, options, {skipConversion : true}), callback);
            });

        });


    }, next);
}

module.exports = {
    updateDependencies: updateDependencies
}